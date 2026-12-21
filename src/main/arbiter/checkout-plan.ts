import fs from 'node:fs/promises'
import path from 'node:path'
import { resolveBranchName } from '../../shared/arbiter/branch-template'
import type { ArbiterParams, ArbiterResults } from '../../shared/arbiter/ipc-contract'
import type {
  ArbiterAggregateProject,
  MountedSubRepoMeta,
  WorkspaceBranchNamingOverride
} from '../../shared/arbiter/types'
import { mapWithConcurrencyUntilFailure } from '../../shared/concurrency/map-with-concurrency'
import { isBranchNameValid } from '../../shared/git/branch-switch-target'
import type { Repo } from '../../shared/repository/repo-types'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { runTaskFolderGit as git } from '../runtime/workspaces/task-folder/task-folder-git'
import type { ArbiterContext } from './ipc-handlers'
import { assertContained, resolveSelectedRepos, validateContainerName } from './path-safety'
import { branchInUse } from './unmount-guard'
import { commitOid } from './member-inspection'
import { type Workspace, manifestName } from './container-state'

export type Selection = ArbiterParams['createPhysicalWorkspace'] | ArbiterParams['attachSubRepos']

export function planMembers(
  project: ArbiterAggregateProject,
  params: Pick<
    Selection,
    'selectedRelPaths' | 'includeSpecHub' | 'memberBaseBranches' | 'memberBranchOverrides'
  >,
  slug: string,
  changeId?: string,
  branchNaming?: WorkspaceBranchNamingOverride
) {
  const selected = resolveSelectedRepos(project, params.selectedRelPaths, params.includeSpecHub)
  return selected.map((source) => {
    const { relPath, name, isSpecHub, defaultBranch } = source
    const lookup = (map?: Record<string, string>, key = relPath) =>
      map && Object.hasOwn(map, key) ? map[key] : undefined
    const branch =
      lookup(params.memberBranchOverrides) ??
      resolveBranchName(project, source, slug, changeId, branchNaming)
    const override = lookup(params.memberBaseBranches)
    const configured = lookup(project.repoBaseBranches) ?? lookup(project.repoBaseBranches, name)
    const baseBranch = override ?? configured ?? defaultBranch
    if (!isBranchNameValid(branch) || branch === 'HEAD' || !isBranchNameValid(baseBranch)) {
      throw new Error(`invalid_branch: ${relPath}`)
    }
    return {
      source,
      baseOrigin: override ? 'override' : configured ? 'project' : 'default',
      item: { relPath, branch, baseBranch, isSpecHub }
    }
  })
}

type Plan = ReturnType<typeof planMembers>[number]
type PlannedCheckout = Plan & { mountRelPath: string }

function allocateMountRelPaths(
  root: string,
  members: Workspace['members'],
  plans: Plan[]
): PlannedCheckout[] {
  const occupied = new Set<string>(['.git', manifestName.toLowerCase()])
  const resolvedRoot = path.resolve(root)
  for (const member of members) {
    const first = path.relative(resolvedRoot, path.resolve(member.checkoutPath)).split(path.sep)[0]
    if (first) {
      occupied.add(first.toLowerCase())
    }
  }
  const nameCounts = new Map<string, number>()
  for (const plan of plans) {
    const key = plan.source.name.toLowerCase()
    nameCounts.set(key, (nameCounts.get(key) ?? 0) + 1)
  }
  const direct = new Map<Plan, string>()
  for (const plan of plans) {
    const key = plan.source.name.toLowerCase()
    if (nameCounts.get(key) === 1 && !occupied.has(key)) {
      direct.set(plan, plan.source.name)
      occupied.add(key)
    }
  }
  return plans.map((plan) => {
    const existing = direct.get(plan)
    if (existing) {
      return { ...plan, mountRelPath: existing }
    }
    const base = plan.source.relPath.replaceAll('/', '-')
    let candidate = base
    let suffix = 2
    while (occupied.has(candidate.toLowerCase())) {
      candidate = `${base}-${suffix}`
      suffix += 1
    }
    occupied.add(candidate.toLowerCase())
    return { ...plan, mountRelPath: candidate }
  })
}

export async function previewBranchNames(
  _ctx: ArbiterContext,
  _repo: Repo,
  project: ArbiterAggregateProject,
  params: ArbiterParams['previewBranchNames']
): Promise<ArbiterResults['previewBranchNames']> {
  const dirName = params.changeSlug?.trim() || params.containerName.trim()
  validateContainerName(dirName)
  const plans = planMembers(project, params, dirName, params.changeId, params.branchNaming)
  return { items: plans.map(({ item }) => item) }
}

export async function preflight(
  project: ArbiterAggregateProject,
  workspace: Workspace,
  plans: Plan[]
): Promise<PlannedCheckout[]> {
  const { root, members } = workspace
  if (members.length + plans.length > 200) {
    throw new Error('container_member_limit')
  }
  for (const { source, item } of plans) {
    if (
      members.some((m) => m.memberId === item.relPath) ||
      ['.git', manifestName.toLowerCase()].includes(source.name.toLowerCase())
    ) {
      throw new Error(`duplicate_checkout: ${item.relPath}`)
    }
  }
  const planned = allocateMountRelPaths(root, members, plans)
  const checks = await mapWithConcurrencyUntilFailure(
    planned,
    8,
    async ({ source, item, mountRelPath }) => {
      const { relPath, branch } = item
      const checkout = path.resolve(root, mountRelPath)
      const relative = path.relative(root, checkout)
      if (
        !relative ||
        relative.startsWith(`..${path.sep}`) ||
        relative === '..' ||
        path.isAbsolute(relative)
      ) {
        throw new Error(`path_not_contained: ${checkout}`)
      }
      await assertContained(project.rootPath, checkout)
      if (
        await fs.lstat(checkout).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== 'ENOENT') {
            throw error
          }
        })
      ) {
        throw new Error(`checkout_exists: ${checkout}`)
      }
      const cwd = source.absPath
      if (!source.isSpecHub) {
        await assertContained(project.rootPath, cwd)
      }
      const marker = await fs.lstat(path.join(cwd, '.git'))
      if (!marker.isDirectory() && !marker.isFile()) {
        throw new Error(`unsafe_source: ${cwd}`)
      }
      const [, list] = await Promise.all([
        git(cwd, ['check-ref-format', '--branch', branch]),
        git(cwd, ['worktree', 'list', '--porcelain'])
      ])
      return branchInUse(list, branch) ? { relPath, branch } : null
    }
  )
  const conflicts = checks.filter(Boolean)
  if (conflicts.length) {
    throw new Error(`branch_conflict: ${JSON.stringify(conflicts)}`)
  }
  return planned
}

async function remoteBranch(cwd: string, branch: string): Promise<string | undefined> {
  const remotes = (await git(cwd, ['remote'])).split(/\r?\n/).filter(Boolean)
  remotes.sort((a, b) => Number(b === 'origin') - Number(a === 'origin'))
  for (const remote of remotes) {
    const ref = `refs/remotes/${remote}/${branch}`
    try {
      await gitExecFileAsync(['fetch', '--no-tags', '--', remote, `refs/heads/${branch}:${ref}`], {
        cwd,
        timeout: 8000,
        env: { ...process.env, LC_ALL: 'C' }
      })
    } catch (error) {
      if (/couldn't find remote ref/i.test(String(error))) {
        continue
      }
      if (await commitOid(cwd, ref)) {
        return ref
      }
      throw error
    }
    return ref
  }
  return undefined
}

export async function prepareCheckout({ source, item, baseOrigin, mountRelPath }: PlannedCheckout) {
  const cwd = source.absPath
  const { branch, baseBranch, isSpecHub } = item
  const local = await commitOid(cwd, `refs/heads/${branch}`)
  const remote = local ? undefined : await remoteBranch(cwd, branch)
  const refs = [`refs/remotes/origin/${baseBranch}`, `refs/heads/${baseBranch}`, baseBranch]
  let baseOid: string | null = null
  for (const ref of refs) {
    baseOid = await commitOid(cwd, ref)
    if (baseOid) {
      break
    }
  }
  if (!baseOid) {
    baseOid = await git(cwd, ['merge-base', 'HEAD', baseBranch])
  }
  const meta: MountedSubRepoMeta = {
    isSpecHub,
    baseBranch,
    baseOid,
    baseOrigin,
    branchOrigin: local ? 'reused-local' : remote ? 'reused-remote' : 'created',
    identityOrigin: 'creation'
  }
  const expectedHead =
    local ?? (remote ? await git(cwd, ['rev-parse', '--verify', remote]) : baseOid)
  return { source, mountRelPath, branch, remote, baseOid, expectedHead, meta }
}
