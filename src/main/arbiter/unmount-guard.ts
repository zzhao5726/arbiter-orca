import fs from 'node:fs/promises'
import path from 'node:path'
import type { ArbiterParams, ArbiterResults } from '../../shared/arbiter/ipc-contract'
import type {
  ArbiterAggregateProject,
  MountedSubRepoMeta,
  TaskFolderMemberCheckout,
  UnmountPrecheckResult
} from '../../shared/arbiter/types'
import { mapWithConcurrencyUntilFailure } from '../../shared/concurrency/map-with-concurrency'
import type { Repo } from '../../shared/repository/repo-types'
import { runTaskFolderGit as git } from '../runtime/workspaces/task-folder/task-folder-git'
import type { ArbiterContext } from './ipc-handlers'
import { requireMember } from './path-safety'
import { verifyIdentity, physicalWorkspace } from './workspace-identity'
import { digest, inspectMember, containerInventory, commitOid } from './member-inspection'
import { scanContainerMembers } from './container-discovery'

export async function inspectUnmount(
  ctx: ArbiterContext,
  repo: Repo,
  project: ArbiterAggregateProject,
  worktreeId: string,
  memberCheckoutPath?: string
) {
  const workspace = await physicalWorkspace(ctx, repo, project, worktreeId)
  const { root, members, ext } = workspace
  const single = memberCheckoutPath !== undefined
  const targets = single ? [requireMember(members, memberCheckoutPath)] : [...members]
  const isSpecHub = targets.some(
    (m) =>
      ext.subRepoMeta[m.memberId]?.isSpecHub ||
      (project.specHub && path.resolve(m.sourcePath) === path.resolve(project.specHub.path))
  )
  if (single && isSpecHub) {
    throw new Error('spec_hub_protected')
  }
  // 先核验已登记的指针，避免扫描器跟随替换的 .git。
  await mapWithConcurrencyUntilFailure(targets, 8, (member) => verifyIdentity(root, member))
  if (!single) {
    for (const found of await scanContainerMembers(root)) {
      if (targets.some((m) => m.checkoutPath === found.checkoutPath)) {
        continue
      }
      await verifyIdentity(root, found)
      targets.push(found)
    }
  }
  targets.sort((a, b) =>
    a.checkoutPath < b.checkoutPath ? -1 : a.checkoutPath > b.checkoutPath ? 1 : 0
  )
  const inspected = await mapWithConcurrencyUntilFailure(targets, 8, (member) => {
    const source = project.discoveredRepos.find((r) => r.absPath === member.sourcePath)
    const meta = members.includes(member) ? ext.subRepoMeta[member.memberId] : undefined
    return inspectMember(member, meta, source?.defaultBranch)
  })
  const inventory = single ? undefined : await containerInventory(root, targets)
  if (inventory?.unregisteredRepository) {
    throw new Error(`unregistered_repository: ${inventory.unregisteredRepository}`)
  }
  const leftoverFiles = inventory?.leftoverFiles ?? []
  const items = inspected.map((m) => m.item)
  const reasons: string[] = []
  // 独立仓库包含唯一的对象库，不能按 linked worktree 回收。
  if (targets.some((m) => path.relative(m.sourcePath, m.checkoutPath) === '')) {
    reasons.push('standalone_repository')
  }
  if (items.some((i) => i.unpushedCheckStatus === 'base_ref_missing')) {
    reasons.push('base_ref_missing')
  }
  if (items.some((i) => i.dirtyFiles.length || i.untrackedFiles.length || i.unpushedCommits)) {
    reasons.push('dirty_or_unpushed')
  }
  if (leftoverFiles.length) {
    reasons.push('leftover_files')
  }
  const stat = await fs.lstat(root)
  const precheck: UnmountPrecheckResult = {
    allowed: !reasons.length,
    blockedReason: reasons.join(',') || null,
    isSpecHub,
    precheckDigest: digest({
      worktreeId,
      single,
      root,
      identity: `${stat.dev}:${stat.ino}`,
      vectors: inspected.map((m) => m.vector),
      leftoverFiles,
      files: inventory?.files
    }),
    items,
    leftoverFiles
  }
  return { workspace, inspected, inventory, precheck }
}

export async function precheckDetachSubRepo(
  ctx: ArbiterContext,
  repo: Repo,
  project: ArbiterAggregateProject,
  params: ArbiterParams['precheckDetachSubRepo']
): Promise<ArbiterResults['precheckDetachSubRepo']> {
  return (await inspectUnmount(ctx, repo, project, params.worktreeId, params.memberCheckoutPath))
    .precheck
}

export async function precheckRemoveContainer(
  ctx: ArbiterContext,
  repo: Repo,
  project: ArbiterAggregateProject,
  params: ArbiterParams['precheckRemoveContainer']
): Promise<ArbiterResults['precheckRemoveContainer']> {
  return (await inspectUnmount(ctx, repo, project, params.worktreeId)).precheck
}

export function checkConfirmation(
  precheck: UnmountPrecheckResult,
  params: { precheckDigest: string; force?: boolean }
) {
  if (params.precheckDigest !== precheck.precheckDigest) {
    return { error: 'precheck_stale' as const, precheck }
  }
  if (
    !precheck.allowed &&
    (!params.force || precheck.blockedReason?.includes('standalone_repository'))
  ) {
    throw new Error(precheck.blockedReason ?? 'unmount_blocked')
  }
  return null
}

export function branchInUse(list: string, branch: string): boolean {
  return list.split(/\r?\n/).includes(`branch refs/heads/${branch}`)
}

export async function removeMember(
  root: string,
  member: TaskFolderMemberCheckout,
  meta: MountedSubRepoMeta | undefined,
  defaultBranch: string | undefined,
  expected: string | Awaited<ReturnType<typeof inspectMember>>['vector'],
  deleteBranch: boolean,
  force: boolean
): Promise<string[]> {
  const { sourcePath, branch, checkoutPath } = member
  const protectedNames = new Set(['main', 'master', 'develop', 'dev', 'preview', 'beta', 'HEAD'])
  for (const ref of [defaultBranch, meta?.baseBranch]) {
    if (!ref) {
      continue
    }
    const name = ref.replace(/^refs\/(?:remotes|heads)\//, '')
    protectedNames.add(ref)
    protectedNames.add(name)
    protectedNames.add(name.replace(/^[^/]+\//, ''))
    protectedNames.add(ref.replace(/^(?:refs\/)?remotes\/[^/]+\//, ''))
  }
  await verifyIdentity(root, member)
  const { vector, item } = await inspectMember(member, meta, defaultBranch)
  const { checkedOutBranch: current, headOid: head } = vector
  const changed =
    typeof expected === 'string'
      ? head !== expected ||
        current !== branch ||
        item.dirtyFiles.length > 0 ||
        item.untrackedFiles.length > 0
      : digest(vector) !== digest(expected)
  if (changed) {
    throw new Error('precheck_stale')
  }
  await verifyIdentity(root, member)
  await git(sourcePath, ['worktree', 'remove', ...(force ? ['--force'] : []), '--', checkoutPath])
  if (!branch) {
    return current === 'HEAD' ? [] : [current]
  }
  if (
    !deleteBranch ||
    member.branchCreatedByOrca !== true ||
    meta?.branchOrigin !== 'created' ||
    meta.identityOrigin !== 'creation' ||
    current !== branch ||
    protectedNames.has(branch)
  ) {
    return current === 'HEAD' || current === branch ? [branch] : [branch, current]
  }
  try {
    const list = await git(sourcePath, ['worktree', 'list', '--porcelain'])
    if (
      branchInUse(list, branch) ||
      (await commitOid(sourcePath, `refs/heads/${branch}`)) !== head
    ) {
      return [branch]
    }
    await git(sourcePath, ['branch', force ? '-D' : '-d', '--', branch])
    return []
  } catch {
    return [branch]
  }
}
