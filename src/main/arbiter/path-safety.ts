import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import { getDomainGroup } from '../../shared/arbiter/domain-group'
import type {
  ArbiterAggregateProject,
  DiscoveredSourceRepo,
  TaskFolderMemberCheckout
} from '../../shared/arbiter/types'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { stripWin32LongPathPrefix } from '../../shared/file-access/windows-path-access'
import {
  assertPathContainedWithoutIntermediateSymlinks,
  assertRealTaskFolderRoot,
  isCanonicalPathContained
} from '../runtime/workspaces/task-folder/task-folder-symlink'
import { getArbiterStore } from './arbiter-workspace-store'

const DEVICE_NAME = /^(?:con|prn|aux|nul|conin\$|conout\$|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i

export function validateContainerName(name: string): void {
  if (
    !name ||
    name.startsWith('-') ||
    /[\\/:*?"<>|\p{Cc}]|[ .]$/u.test(name) ||
    Buffer.byteLength(name) > 200 ||
    DEVICE_NAME.test(name)
  ) {
    throw new Error(`invalid_container_name: ${name}`)
  }
}

function missingOnly(error: NodeJS.ErrnoException): undefined {
  if (error.code !== 'ENOENT') {
    throw error
  }
  return undefined
}

export async function assertContained(root: string, target: string): Promise<void> {
  const base = path.resolve(stripWin32LongPathPrefix(root))
  const rawTarget = stripWin32LongPathPrefix(target)
  if (!path.isAbsolute(rawTarget) || rawTarget.split(/[\\/]/).includes('..')) {
    throw new Error(`path_not_contained: ${target}`)
  }
  const resolved = path.resolve(rawTarget)
  const identity = await assertRealTaskFolderRoot(base)
  const relative = path.relative(base, resolved)
  if (!identity || !relative || !isCanonicalPathContained(resolved, base)) {
    throw new Error(`path_not_contained: ${target}`)
  }
  let current = base
  for (const segment of relative.split(path.sep)) {
    const next = path.join(current, segment)
    const stat = await lstat(next).catch(missingOnly)
    if (!stat) {
      break
    }
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new Error(`unsafe_directory: ${next}`)
    }
    current = next
  }
  // 原生检查只核验父目录；用虚拟叶节点覆盖最深的已存在目录及其 realpath。
  if (
    !(await assertPathContainedWithoutIntermediateSymlinks(identity, path.join(current, '.git')))
  ) {
    throw new Error(`path_not_contained: ${target}`)
  }
}

export async function assertContainerAvailable(
  project: ArbiterAggregateProject,
  name: string
): Promise<void> {
  validateContainerName(name)
  const parent = path.join(project.rootPath, '.worktrees')
  await assertContained(project.rootPath, path.join(parent, name))
  const key = name.toLowerCase()
  const entries = await readdir(parent).catch(missingOnly)
  const { workspaces } = getArbiterStore().getSnapshot()
  if (
    entries?.some((entry) => entry.toLowerCase() === key) ||
    Object.values(workspaces).some(
      (workspace) =>
        workspace.repoId === project.repoId && workspace.containerName?.toLowerCase() === key
    )
  ) {
    throw new Error(`container_exists: ${name}`)
  }
}

type SelectedRepo = DiscoveredSourceRepo & { isSpecHub: boolean }

export function resolveSelectedRepos(
  project: ArbiterAggregateProject,
  selectedRelPaths: string[],
  includeSpecHub = false
): SelectedRepo[] {
  const hub = project.specHub
  const hubName = hub ? hub.repoName || path.basename(hub.path) : ''
  const hubPath = hub && normalizeRuntimePathForComparison(stripWin32LongPathPrefix(hub.path))
  const sources = new Map(project.discoveredRepos.map((repo) => [repo.relPath, repo]))
  const selected: SelectedRepo[] = []
  let selectHub = includeSpecHub
  let discoveredHub: DiscoveredSourceRepo | undefined
  if (hubPath) {
    discoveredHub = project.discoveredRepos.find(
      (repo) =>
        normalizeRuntimePathForComparison(stripWin32LongPathPrefix(repo.absPath)) === hubPath
    )
  }
  for (const relPath of new Set(selectedRelPaths)) {
    const repo = sources.get(relPath)
    if ((repo && repo === discoveredHub) || (!repo && hub && relPath === hubName)) {
      selectHub = true
      continue
    }
    if (!repo) {
      throw new Error(`unknown_source_repo: ${relPath}`)
    }
    selected.push({ ...repo, isSpecHub: false })
  }
  if (selectHub && hub?.mode === 'branch_pr') {
    validateContainerName(hubName)
    const key = hubName.toLowerCase()
    if (selected.some((repo) => repo.relPath.split('/')[0].toLowerCase() === key)) {
      throw new Error(`duplicate_checkout: ${hubName}`)
    }
    selected.push({
      relPath: hubName,
      name: hubName,
      absPath: hub.path,
      defaultBranch: discoveredHub?.defaultBranch ?? 'main',
      domainGroup: getDomainGroup(hubName),
      isSpecHub: true
    })
  }
  return selected
}

export function requireMember(
  members: TaskFolderMemberCheckout[],
  checkoutPath: string
): TaskFolderMemberCheckout {
  const member = members.find((candidate) => candidate.checkoutPath === checkoutPath)
  if (!member) {
    throw new Error(`unknown_member: ${checkoutPath}`)
  }
  return member
}
