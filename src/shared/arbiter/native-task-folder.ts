import { getRepoExecutionHostId, type ExecutionHostId } from '../execution-host/execution-host'
import {
  isPathInsideOrEqual,
  isRuntimePathAbsolute,
  normalizeRuntimePathForComparison
} from '../file-access/cross-platform-path'
import { stripWin32LongPathPrefix } from '../file-access/windows-path-access'
import { isFolderRepo } from '../repository/repo-kind'
import type { Repo } from '../repository/repo-types'
import { FOLDER_WORKSPACE_INSTANCE_SEPARATOR, getRepoMainWorktreeId } from '../worktree/id'
import type { ArbiterAggregateProject } from './types'

export function isOutsideContainerTree(projectRoot: string, taskRoot: string): boolean {
  const root = stripWin32LongPathPrefix(projectRoot)
  const task = stripWin32LongPathPrefix(taskRoot)
  if (
    !isRuntimePathAbsolute(root) ||
    !isRuntimePathAbsolute(task) ||
    task.split(/[\\/]/).some((segment) => segment === '..' || segment === '.')
  ) {
    return false
  }
  const managed = `${root}/.worktrees`
  return !isPathInsideOrEqual(managed, task) && !isPathInsideOrEqual(task, managed)
}

export function isNativeTaskFolder(
  project: ArbiterAggregateProject,
  repo: Repo,
  hostId: ExecutionHostId,
  worktreeId: string,
  taskRoot: string
): boolean {
  const prefix = `${getRepoMainWorktreeId(repo)}${FOLDER_WORKSPACE_INSTANCE_SEPARATOR}`
  return (
    isFolderRepo(repo) &&
    repo.id === project.repoId &&
    getRepoExecutionHostId(repo) === hostId &&
    (project.executionHostId ?? 'local') === hostId &&
    worktreeId.startsWith(prefix) &&
    worktreeId.length > prefix.length &&
    normalizeRuntimePathForComparison(stripWin32LongPathPrefix(repo.path)) ===
      normalizeRuntimePathForComparison(stripWin32LongPathPrefix(project.rootPath)) &&
    isOutsideContainerTree(project.rootPath, taskRoot)
  )
}
