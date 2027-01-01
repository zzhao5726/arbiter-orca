import { assertWslBridgePathOnline } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import type { Repo } from '#shared/repository/repo-types'
import { getLocalWorkspaceForRemoval } from '../../../arbiter/folder-removal'
import { getArbiterStore } from '../../../arbiter/arbiter-workspace-store'
import { notifyArbiterChange } from '../../../arbiter/ipc-handlers'
import { withWorktreeMutex } from '../../../arbiter/worktree-mutex'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { RemoveWorktreeResult } from '#shared/worktree/create-types'
import { killAllProcessesForWorktree } from '../../../runtime/workspaces/removal/lazy-worktree-teardown'
import { withWorktreeRemoveStageSpan } from '../../../observability/instrumentation'
import { preservedBranchCleanupScopeKey } from '#shared/git/branches/preserved-branch-cleanup'
import { notifyWorktreesChanged } from '../../catalog/worktree-change-notifications'
import { clearProviderPtyState } from '../../../ipc/pty/provider/state-cleanup'
import { getLocalPtyProvider } from '../../../providers/pty/registry'
import type { RemoveWorktreeArgs, WorktreeRemovalContext } from './worktree-removal-request'
import { getFolderWorkspaceRootId } from '../../catalog/folder-workspace-model'
import { preservedBranchCleanupByScope } from './preserved-branch-cleanup'
import { cancelLocalNaming } from '../../../text-generation/execution/source-control-generation-lanes'
import { removeWorktreeMetadataAndTransientState } from './worktree-removal-ownership'
import { teardownStops } from '../../../runtime/workspaces/removal/owned-session-teardown-policy'
import {
  gateFolderWorkspaceRemovalOnArchiveHook,
  removeFolderWorkspaceRunnerFiles
} from '../folder-workspace-archive-hook'
import {
  hostWorktreeTargetForRepo,
  readWorktreeMetaForRepo
} from '../../../persistence/host-qualified-worktree-meta'
import { getLocalProjectWorktreeGitOptions } from '../../execution-host/project-runtime-git-options'
import { hasEffectiveArchiveScriptAsync } from '../../../workspace-hooks/archive-hook-config-lookup'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { shouldDeleteWorkspaceBranch } from '../should-delete-workspace-branch'
import {
  assertCompanionMembersCleanForRemoval,
  cleanupCompanionMembersForWorktree
} from '../../../runtime/workspaces/task-folder/project-worktree-companion-cleanup'

export async function removeFolderWorkspace(
  context: WorktreeRemovalContext,
  args: RemoveWorktreeArgs,
  repo: Repo,
  repoId: string,
  removalHostId: ExecutionHostId
): Promise<RemoveWorktreeResult> {
  const { mainWindow, store, runtime } = context
  const isRootId = args.worktreeId === getFolderWorkspaceRootId(repo)
  const existingMeta =
    readWorktreeMetaForRepo(store, args.worktreeId, repo) ?? store.getWorktreeMeta(args.worktreeId)
  if (
    existingMeta?.taskFolderRoot &&
    existingMeta.hostId &&
    existingMeta.hostId !== removalHostId
  ) {
    throw new Error('工作区与待删除目录的宿主不一致')
  }
  if (removalHostId === LOCAL_EXECUTION_HOST_ID) {
    const worktreeId = args.worktreeId
    const workspace = await getLocalWorkspaceForRemoval(repo, worktreeId, existingMeta)
    const sidecar = getArbiterStore()
    const isLegacyAggregateRoot =
      isRootId && Boolean(sidecar.getSnapshot().projects[repoId]) && !existingMeta?.taskFolderRoot
    if (workspace?.kind === 'virtual' || isLegacyAggregateRoot) {
      return withWorktreeMutex(removalHostId, repoId, () =>
        withWorktreeMutex(removalHostId, worktreeId, async () => {
          const snap = sidecar.getSnapshot()
          const current = snap.workspaces[worktreeId]
          const valid = isRootId
            ? Boolean(snap.projects[repoId]) &&
              (!current || (current.repoId === repoId && current.kind === 'virtual'))
            : current?.repoId === repoId && current.kind === 'virtual'
          if (!valid) {
            throw new Error('会话分组已变更，请刷新后重试')
          }
          await killAllProcessesForWorktree(worktreeId, {
            runtime,
            resolvedWorktreeId: worktreeId,
            localProvider: getLocalPtyProvider(),
            onPtyStopped: clearProviderPtyState,
            closeStructuredSessions: teardownStops('folder-removal', 'structured-chat')
          })
          await removeWorktreeMetadataAndTransientState(
            { store, runtime, entryPoint: 'folder-removal' },
            worktreeId,
            removalHostId,
            args.snapshotPruneBatchId
          )
          await sidecar.update((draft) => {
            delete draft.workspaces[worktreeId]
            if (isRootId && draft.projects[repoId]) {
              draft.projects[repoId].rootWorkspaceDismissed = true
            }
          })
          notifyArbiterChange({ store, runtime }, repoId, worktreeId)
          return {}
        })
      )
    }
  }
  if (isRootId) {
    throw new Error('Cannot delete the project root workspace. Remove the folder project instead.')
  }
  if (existingMeta?.taskFolderRoot) {
    // A Task Folder rooted in an offline distro is read below even when forced.
    assertWslBridgePathOnline(existingMeta.taskFolderRoot)
  }
  if (existingMeta?.taskFolderRoot && existingMeta.taskFolderMembers) {
    await assertCompanionMembersCleanForRemoval({
      taskFolderRoot: existingMeta.taskFolderRoot,
      members: existingMeta.taskFolderMembers,
      anchorCheckoutPath: '',
      worktreeId: args.worktreeId,
      discardSubmoduleWork: args.allowUnverifiedPtyStop,
      force: args.force
    })
  }
  // Archive failure must refuse before watcher, PTY or metadata teardown (#19334).
  const archiveHookOverride = await gateFolderWorkspaceRemovalOnArchiveHook({
    store,
    repo,
    worktreeId: args.worktreeId,
    displayName: existingMeta?.displayName ?? repo.displayName,
    ...(existingMeta?.taskFolderRoot ? { workspacePath: existingMeta.taskFolderRoot } : {}),
    runArchive: !args.skipArchive,
    allowFailure: args.allowFailedArchiveHook === true,
    runtimeTarget: () => getLocalProjectWorktreeGitOptions(store, repo)
  })
  // When skipped, check for a configured archive script without starting a stopped WSL distro.
  const archiveSkipped =
    args.skipArchive === true &&
    isRepoOnCatalogHost(repo) &&
    (await hasEffectiveArchiveScriptAsync(repo, undefined, {
      canReadFilesystem: async () => !(await blockedWslDistroForPath(repo.path))
    }))
  const ownerHost = parseExecutionHostId(removalHostId)
  const gate = await runtime.parts.commands.acquireFileWatcherRemoval(
    repo.path,
    ownerHost?.kind === 'ssh' ? ownerHost.targetId : undefined
  )
  try {
    // Shared-root folder removal has no Git step to close shells; stop them before dropping metadata.
    await withWorktreeRemoveStageSpan('pty_sweep', 'folder', async () => {
      // Fence by resolved repo ownership; same-ID metadata can describe another host's workspace.
      const externalHost = ownerHost?.kind === 'ssh' || ownerHost?.kind === 'runtime'
      await killAllProcessesForWorktree(args.worktreeId, {
        runtime,
        resolvedWorktreeId: args.worktreeId,
        ...(ownerHost?.kind === 'ssh' ? { resolvedConnectionId: ownerHost.targetId } : {}),
        ...(ownerHost?.kind === 'runtime'
          ? { resolvedRuntimeEnvironmentId: ownerHost.environmentId }
          : {}),
        localProvider: getLocalPtyProvider(),
        onPtyStopped: clearProviderPtyState,
        // PTY inventories cannot see structured sessions; close them before forgetting the workspace.
        closeStructuredSessions: teardownStops('folder-removal', 'structured-chat'),
        ...(externalHost ? { includeProviderInventory: false, includeLocalRegistry: false } : {})
      }).catch((err) => {
        console.warn(`[worktree-teardown] failed for ${args.worktreeId}:`, err)
      })
    })
    if (existingMeta?.taskFolderRoot && existingMeta.taskFolderMembers) {
      cancelLocalNaming(existingMeta.taskFolderRoot)
      await cleanupCompanionMembersForWorktree({
        taskFolderRoot: existingMeta.taskFolderRoot,
        members: existingMeta.taskFolderMembers,
        anchorCheckoutPath: '',
        worktreeId: args.worktreeId,
        discardSubmoduleWork: args.allowUnverifiedPtyStop,
        force: args.force,
        deleteBranch: shouldDeleteWorkspaceBranch(existingMeta),
        onRemainingMembers: (taskFolderMembers) => {
          store.setWorktreeMeta(hostWorktreeTargetForRepo(args.worktreeId, repo), {
            taskFolderMembers
          })
        }
      })
    }
    await withWorktreeRemoveStageSpan('metadata_purge', 'folder', async () => {
      removeWorktreeMetadataAndTransientState(
        { store, runtime, entryPoint: 'folder-removal' },
        args.worktreeId,
        removalHostId,
        args.snapshotPruneBatchId
      )
    })
    preservedBranchCleanupByScope.delete(
      preservedBranchCleanupScopeKey({ worktreeId: args.worktreeId, hostId: removalHostId })
    )
    removeFolderWorkspaceRunnerFiles(repo, args.worktreeId)
    notifyWorktreesChanged(mainWindow, repoId)
    return {
      ...(archiveHookOverride ? { archiveHookOverride } : {}),
      ...(archiveSkipped ? { archiveHookSkipped: { reason: 'skipped' as const } } : {})
    }
  } finally {
    await gate.finish(false)
  }
}
