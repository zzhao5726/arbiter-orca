import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { openArbiterUnmountGuard } from '../dialogs/ArbiterUnmountGuardDialog'
import { arbiterWorkspaceClient } from '../runtime/arbiter-workspace-client'
import { getArbiterSnapshot } from '../store/use-arbiter-workspace-store'
import { isNativeTaskFolder } from '../../../../shared/arbiter/native-task-folder'
import { isFolderRepo } from '../../../../shared/repository/repo-kind'
import type { Worktree } from '../../../../shared/worktree/types'
import type { ArbiterSnapshot, ExecutionHostId } from '../../../../shared/arbiter/types'
import { useAppStore } from '@/store/index'
import { getWorktreeOnHostFromState } from '@/store/workspaces/selection/worktree-on-host-selector'
import {
  getRepoExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { showWorkspaceListChangedToast } from '@/components/sidebar/worktree-list/listing/stale-workspace-list-toast'
import type { AppState } from '@/store/types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeBatchDeleteOptions } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-request'
import { collectRemovalUnsavedFiles } from '@/components/editor/save/flush/removal-unsaved-editor-files'

type DeletionOwner = { executionHostId: ExecutionHostId; repo: Repo | undefined }

function deletionOwner(state: AppState, target: Worktree): DeletionOwner | null {
  const runtime = target.runtimeOwnerEnvironmentId
  const host = target.hostId ?? (runtime ? toRuntimeExecutionHostId(runtime) : undefined)
  const paired = getPairedWebClientEnvironmentId(state)
  const catalogHost: ExecutionHostId = paired ? toRuntimeExecutionHostId(paired) : 'local'
  const repoHost = (repo: Repo): ExecutionHostId => {
    const id = getRepoExecutionHostId(repo)
    return id === 'local' ? catalogHost : id
  }
  const explicitHost = host === 'local' ? catalogHost : host
  const matches = state.repos.filter(
    (repo) => repo.id === target.repoId && (!explicitHost || repoHost(repo) === explicitHost)
  )
  const [repo] = matches
  const owner = explicitHost ?? (repo && repoHost(repo))
  if (!owner || matches.length > 1) {
    return null
  }
  return { executionHostId: owner, repo }
}

export function routeArbiterDeletion(
  targets: Worktree[],
  options: WorktreeBatchDeleteOptions,
  runNativeBatchDelete: (targets: Worktree[], options: WorktreeBatchDeleteOptions) => void,
  otherwise: () => void
): void {
  const state = useAppStore.getState()
  const snapshots = new Map<ExecutionHostId, ArbiterSnapshot>()
  const missing = new Set<ExecutionHostId>()
  const resolved: { target: Worktree; owner: DeletionOwner }[] = []
  for (const target of targets) {
    const row = target.hostId ? target : getWorktreeOnHostFromState(state, target.id, undefined)
    if (
      !row ||
      row.instanceId !== target.instanceId ||
      row.taskFolderRoot !== target.taskFolderRoot ||
      (target.runtimeOwnerEnvironmentId &&
        row.runtimeOwnerEnvironmentId !== target.runtimeOwnerEnvironmentId)
    ) {
      showWorkspaceListChangedToast()
      return
    }
    const owner = deletionOwner(state, row)
    if (!owner) {
      showWorkspaceListChangedToast()
      return
    }
    resolved.push({ target: row, owner })
  }
  const rows = resolved.filter(
    ({ target, owner: { executionHostId, repo } }) =>
      !executionHostId.startsWith('ssh:') && (!repo || isFolderRepo(repo) || target.taskFolderRoot)
  )
  for (const {
    target,
    owner: { executionHostId, repo }
  } of rows) {
    const snapshot = getArbiterSnapshot(executionHostId)
    if (snapshot) {
      snapshots.set(executionHostId, snapshot)
    } else if (repo || target.taskFolderRoot) {
      missing.add(executionHostId)
    }
  }

  function dispatch(): void {
    let hasVirtual = false
    for (const {
      target,
      owner: { executionHostId, repo }
    } of rows) {
      const snapshot = snapshots.get(executionHostId)
      const project = snapshot?.projects[target.repoId]
      const workspace = snapshot?.workspaces[target.id]
      if (!project && !workspace) {
        continue
      }
      if (!workspace && project && !target.isMainWorktree) {
        if (!target.taskFolderRoot) {
          hasVirtual = true
          continue
        }
        if (
          repo &&
          target.path === target.taskFolderRoot &&
          isNativeTaskFolder(project, repo, executionHostId, target.id, target.taskFolderRoot)
        ) {
          continue
        }
      }
      if (
        !project ||
        !workspace ||
        workspace.repoId !== target.repoId ||
        (workspace.executionHostId ?? 'local') !== executionHostId ||
        (project.executionHostId ?? 'local') !== executionHostId ||
        (workspace.kind === 'virtual' && target.taskFolderRoot)
      ) {
        showWorkspaceListChangedToast()
        return
      }
      if (workspace.isDefault || target.isMainWorktree) {
        toast.error(
          translate(
            'arbiter.sidebar.defaultProtected',
            'The default virtual space cannot be deleted.'
          )
        )
        return
      }
      if (workspace.kind === 'virtual') {
        hasVirtual = true
        continue
      }
      if (targets.length > 1) {
        toast.error(
          translate(
            'arbiter.sidebar.deleteSeparately',
            'Each physical container requires a separate precheck. Delete one at a time.'
          )
        )
        return
      }
      if (collectRemovalUnsavedFiles(useAppStore.getState, targets).length) {
        toast.error(
          translate(
            'arbiter.sidebar.unsavedFiles',
            'Save or close unsaved files before deleting the container.'
          )
        )
        return
      }
      void openArbiterUnmountGuard({ executionHostId, worktreeId: target.id }).then((removed) => {
        if (removed) {
          options.onDeleted?.([{ id: target.id, executionHostId }])
        }
      })
      return
    }
    if (hasVirtual) {
      runNativeBatchDelete(targets, { ...options, forceConfirm: true, forceOnConfirm: false })
      return
    }
    otherwise()
  }

  if (!missing.size) {
    dispatch()
    return
  }
  // Native lists can include hosts other than the one subscribed by the sidebar.
  void Promise.all(
    Array.from(missing, async (executionHostId) => {
      snapshots.set(executionHostId, await arbiterWorkspaceClient.getSnapshot({ executionHostId }))
    })
  ).then(
    () => {
      const current = useAppStore.getState()
      for (const entry of resolved) {
        const { target, owner } = entry
        const row = getWorktreeOnHostFromState(current, target.id, target.hostId)
        const latest = row && deletionOwner(current, row)
        if (
          !row ||
          row.instanceId !== target.instanceId ||
          row.hostId !== target.hostId ||
          row.runtimeOwnerEnvironmentId !== target.runtimeOwnerEnvironmentId ||
          latest?.executionHostId !== owner.executionHostId ||
          latest.repo?.path !== owner.repo?.path ||
          row.taskFolderRoot !== target.taskFolderRoot
        ) {
          showWorkspaceListChangedToast()
          return
        }
      }
      dispatch()
    },
    (error: unknown) => toast.error(String(error))
  )
}
