import fs from 'node:fs/promises'
import path from 'node:path'
import type { ArbiterAggregateProject, TaskFolderMemberCheckout } from '../../shared/arbiter/types'
import type { Repo } from '../../shared/repository/repo-types'
import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'
import { listRegisteredPtys } from '../memory/pty-registry'
import { readWorktreeMetaForRepo } from '../persistence/host-qualified-worktree-meta'
import { worktreePtyOwnership } from '../providers/pty/worktree-ownership'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { companionMarkerInodeMatches } from '../runtime/workspaces/task-folder/companion-marker-identity'
import { runTaskFolderGit as git } from '../runtime/workspaces/task-folder/task-folder-git'
import { getArbiterStore } from './arbiter-workspace-store'
import type { ArbiterContext } from './ipc-handlers'
import { assertContained, validateContainerName } from './path-safety'

export async function hasLiveSessionsForWorktree(
  runtime: OrcaRuntimeService,
  worktreeId: string
): Promise<boolean> {
  const provider = runtime.parts.host.getLocalProvider()
  if (!provider) {
    return true
  }
  try {
    const [listed, processes] = await Promise.all([
      runtime.parts.queries.listTerminals(`id:${worktreeId}`, 10_000, {
        requireFreshPtyLiveness: true
      }),
      provider.listProcesses({ worktreeId, deadlineMs: Date.now() + 5000 })
    ])
    const host = getStructuredAgentSessionHost()
    return (
      listed.truncated ||
      listed.terminals.some((t) => t.connected || t.verdict === 'unverifiable') ||
      processes.some(worktreePtyOwnership(worktreeId)) ||
      listRegisteredPtys().some(
        (p) => p.worktreeId && physicalWorkspaceOf(p.worktreeId) === worktreeId
      ) ||
      (host !== null &&
        host.deps.store.listConversations().some(
          ({ location, ownerObservation, sessionId }) =>
            location.executionHostId === 'local' &&
            physicalWorkspaceOf(location.workspaceId) === worktreeId &&
            // agentRunning 还覆盖持久化预留之前已发起的启动请求。
            (ownerObservation.claimStatus !== 'released' ||
              host.reads.agentRunning(sessionId) ||
              host.reads.startWindingDown(sessionId))
        ))
    )
  } catch (error) {
    console.warn('[arbiter] 会话状态未知，保留容器', worktreeId, error)
    return true
  }
}

export async function physicalWorkspace(
  ctx: ArbiterContext,
  repo: Repo,
  project: ArbiterAggregateProject,
  worktreeId: string
) {
  const ext = getArbiterStore().getSnapshot().workspaces[worktreeId]
  const meta = readWorktreeMetaForRepo(ctx.store, worktreeId, repo)
  if (
    ext?.kind !== 'physical' ||
    ext.repoId !== repo.id ||
    project.repoId !== repo.id ||
    ext.worktreeId !== worktreeId ||
    !ext.containerName ||
    !meta?.taskFolderId ||
    !meta.taskFolderRoot ||
    !meta.taskFolderMembers
  ) {
    throw new Error('physical_workspace_required')
  }
  const root = meta.taskFolderRoot
  try {
    validateContainerName(ext.containerName)
    if (path.join(project.rootPath, '.worktrees', ext.containerName) !== root) {
      throw new Error(root)
    }
    await assertContained(project.rootPath, root)
    if (!(await fs.lstat(root)).isDirectory()) {
      throw new Error(root)
    }
  } catch (cause) {
    throw new Error('identity_mismatch', { cause })
  }
  return { ext, meta, root, members: meta.taskFolderMembers }
}

export async function memberIdentity(
  root: string,
  checkoutPath: string,
  stored?: TaskFolderMemberCheckout
) {
  await assertContained(path.dirname(path.dirname(root)), root)
  await assertContained(root, checkoutPath)
  const marker = await fs.lstat(path.join(checkoutPath, '.git'))
  if (
    (!marker.isFile() && !marker.isDirectory()) ||
    (stored &&
      (!stored.gitMarkerInode || !companionMarkerInodeMatches(stored.gitMarkerInode, marker.ino)))
  ) {
    throw new Error('identity_mismatch')
  }
  const [dir, canonicalRoot, canonicalCheckout] = await Promise.all([
    git(checkoutPath, ['rev-parse', '--git-dir']),
    fs.realpath(root),
    fs.realpath(checkoutPath)
  ])
  const relative = path.relative(canonicalRoot, canonicalCheckout)
  const gitdirPath = path.resolve(checkoutPath, dir)
  if (
    !relative ||
    relative === '..' ||
    relative.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relative) ||
    (stored && stored.gitdirPath !== gitdirPath)
  ) {
    throw new Error('identity_mismatch')
  }
  return {
    gitdirPath,
    gitMarkerInode: `${marker.dev}:${marker.ino}`
  }
}

export async function verifyIdentity(
  root: string,
  member: TaskFolderMemberCheckout
): Promise<void> {
  try {
    await memberIdentity(root, member.checkoutPath, member)
  } catch (cause) {
    throw new Error('identity_mismatch', { cause })
  }
}
