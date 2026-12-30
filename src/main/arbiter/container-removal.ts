import fs from 'node:fs/promises'
import path from 'node:path'
import type { ArbiterParams, ArbiterResults } from '../../shared/arbiter/ipc-contract'
import { resolveEffectivePrimaryRepo } from '../../shared/arbiter/primary-repo'
import type { ArbiterAggregateProject, ArbiterWorkspaceExt } from '../../shared/arbiter/types'
import { getRepoExecutionHostId } from '../../shared/execution-host/execution-host'
import type { Repo } from '../../shared/repository/repo-types'
import { getErrorCode } from '../git/worktrees/worktree-operation-options'
import { killAllProcessesForWorktree } from '../runtime/workspaces/removal/lazy-worktree-teardown'
import { getArbiterStore } from './arbiter-workspace-store'
import type { ArbiterContext } from './ipc-handlers'
import { assertContained } from './path-safety'
import { checkConfirmation, inspectUnmount, removeMember } from './unmount-guard'
import { containerInventory, removeInventory } from './member-inspection'
import { hasLiveSessionsForWorktree, physicalWorkspace } from './workspace-identity'
import { persist, writeManifest } from './container-state'

async function forget(ctx: ArbiterContext, repo: Repo, worktreeId: string) {
  await ctx.runtime.parts.workspaceRemoval.removeWorktreeMetadataAndHistory(
    ctx.store,
    worktreeId,
    getRepoExecutionHostId(repo)
  )
  await getArbiterStore().update((draft) => {
    delete draft.workspaces[worktreeId]
  })
}

export async function cleanupPendingContainer(
  ctx: ArbiterContext,
  worktreeId: string
): Promise<boolean> {
  const { workspaces, projects } = getArbiterStore().getSnapshot()
  const ext = workspaces[worktreeId]
  if (ext?.emptyCleanupState !== 'pending_cleanup') {
    return false
  }
  const repo = ctx.store.getRepoForHost(ext.repoId, 'local')
  const project = projects[ext.repoId]
  if (!repo || !project) {
    return false
  }
  const workspace = await physicalWorkspace(ctx, repo, project, worktreeId)
  if (workspace.members.length || (await hasLiveSessionsForWorktree(ctx.runtime, worktreeId))) {
    return false
  }
  try {
    const inventory = await containerInventory(workspace.root, [])
    if (inventory.leftoverFiles.length) {
      return false
    }
    await removeInventory(workspace.root, inventory)
  } catch (error) {
    if (!['EBUSY', 'EPERM', 'ENOTEMPTY'].includes(getErrorCode(error) ?? '')) {
      throw error
    }
    await writeManifest(workspace).catch((cause: NodeJS.ErrnoException) => {
      if (cause.code !== 'EBUSY' && cause.code !== 'EPERM') {
        throw cause
      }
    })
    return false
  }
  await forget(ctx, repo, worktreeId)
  return true
}

export async function detachSubRepo(
  ctx: ArbiterContext,
  repo: Repo,
  project: ArbiterAggregateProject,
  params: ArbiterParams['detachSubRepo']
): Promise<ArbiterResults['detachSubRepo']> {
  const { worktreeId, memberCheckoutPath } = params
  const { workspace, inspected, precheck } = await inspectUnmount(
    ctx,
    repo,
    project,
    worktreeId,
    memberCheckoutPath
  )
  const stale = checkConfirmation(precheck, params)
  if (stale) {
    return stale
  }
  const { member, meta, defaultBranch, vector } = inspected[0]
  const { root, ext } = workspace
  let keptBranches: string[]
  try {
    keptBranches = await removeMember(
      root,
      member,
      meta,
      defaultBranch,
      vector,
      params.deleteBranch ?? workspace.meta.preserveBranchOnDelete !== true,
      params.force === true
    )
  } catch (error) {
    if (!(error instanceof Error) || error.message !== 'precheck_stale') {
      throw error
    }
    const fresh = await inspectUnmount(ctx, repo, project, worktreeId, memberCheckoutPath)
    return { error: 'precheck_stale', precheck: fresh.precheck }
  }
  for (let dir = path.dirname(memberCheckoutPath); dir !== root; dir = path.dirname(dir)) {
    await assertContained(root, dir)
    if (
      !(await fs.rmdir(dir).then(
        () => true,
        () => false
      ))
    ) {
      break
    }
  }
  const members = workspace.members.filter((m) => m.checkoutPath !== memberCheckoutPath)
  const subRepoMeta = { ...ext.subRepoMeta }
  delete subRepoMeta[member.memberId]
  const primaryRepo = resolveEffectivePrimaryRepo(members, subRepoMeta, ext.primaryRepo)?.memberId
  const nextExt: ArbiterWorkspaceExt = {
    ...ext,
    subRepoMeta,
    emptyCleanupState: members.length ? 'active' : 'pending_cleanup'
  }
  if (primaryRepo) {
    nextExt.primaryRepo = primaryRepo
  } else {
    delete nextExt.primaryRepo
  }
  const worktree = await persist(ctx, repo, {
    ...workspace,
    members,
    ext: nextExt
  })
  const containerCleaned = !members.length && (await cleanupPendingContainer(ctx, worktreeId))
  return {
    worktree: containerCleaned ? null : worktree,
    containerCleaned,
    pendingEmptyCleanup: !members.length && !containerCleaned,
    keptBranches
  }
}

export async function removePhysicalContainer(
  ctx: ArbiterContext,
  repo: Repo,
  project: ArbiterAggregateProject,
  params: ArbiterParams['removePhysicalContainer']
): Promise<ArbiterResults['removePhysicalContainer']> {
  const { worktreeId } = params
  const { precheck } = await inspectUnmount(ctx, repo, project, worktreeId)
  const stale = checkConfirmation(precheck, params)
  if (stale) {
    return stale
  }
  const { runtime } = ctx
  const localProvider = runtime.parts.host.getLocalProvider()
  if (!localProvider) {
    throw new Error('pty_provider_unavailable')
  }
  await killAllProcessesForWorktree(worktreeId, {
    runtime,
    resolvedWorktreeId: worktreeId,
    localProvider,
    onPtyStopped: runtime.parts.host.onPtyStopped ?? undefined,
    closeStructuredSessions: true,
    requirePhysicalStop: true
  })
  const recheck = await inspectUnmount(ctx, repo, project, worktreeId)
  const changed = checkConfirmation(recheck.precheck, params)
  if (changed) {
    return changed
  }
  const { workspace, inspected, inventory } = recheck
  const { root, ext } = workspace
  const keptBranches: string[] = []
  const removed = new Set<string>()
  try {
    for (const { member, meta, defaultBranch, vector } of inspected) {
      keptBranches.push(
        ...(await removeMember(
          root,
          member,
          meta,
          defaultBranch,
          vector,
          params.deleteBranch ?? workspace.meta.preserveBranchOnDelete !== true,
          params.force === true
        ))
      )
      removed.add(member.checkoutPath)
    }
    await removeInventory(root, inventory!)
  } catch (error) {
    if (removed.size || !inspected.length) {
      const members = workspace.members.filter((m) => !removed.has(m.checkoutPath))
      const subRepoMeta = { ...ext.subRepoMeta }
      for (const m of workspace.members) {
        if (removed.has(m.checkoutPath)) {
          delete subRepoMeta[m.memberId]
        }
      }
      const primaryRepo = resolveEffectivePrimaryRepo(
        members,
        subRepoMeta,
        ext.primaryRepo
      )?.memberId
      const nextExt: ArbiterWorkspaceExt = { ...ext, subRepoMeta }
      if (primaryRepo) {
        nextExt.primaryRepo = primaryRepo
      } else {
        delete nextExt.primaryRepo
      }
      await persist(ctx, repo, { ...workspace, members, ext: nextExt })
    }
    if (error instanceof Error && error.message === 'precheck_stale') {
      const fresh = await inspectUnmount(ctx, repo, project, worktreeId)
      return { error: 'precheck_stale', precheck: fresh.precheck }
    }
    throw error
  }
  await forget(ctx, repo, worktreeId)
  return { removed: true, keptBranches }
}
