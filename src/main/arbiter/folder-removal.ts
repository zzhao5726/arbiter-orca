import { isNativeTaskFolder, isOutsideContainerTree } from '../../shared/arbiter/native-task-folder'
import type { Repo } from '../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import { assertRealTaskFolderRoot } from '../runtime/workspaces/task-folder/task-folder-symlink'
import { getArbiterStore } from './arbiter-workspace-store'

export async function getLocalWorkspaceForRemoval(
  repo: Repo,
  worktreeId: string,
  meta: WorktreeMeta | undefined
) {
  const sidecar = getArbiterStore()
  const { projects, workspaces } = sidecar.getSnapshot()
  const project = projects[repo.id]
  const workspace = workspaces[worktreeId]
  if (workspace?.kind === 'physical') {
    throw new Error('物理容器必须经 precheckRemoveContainer 和 removePhysicalContainer 删除')
  }
  if (!meta?.taskFolderRoot) {
    return workspace
  }
  sidecar.assertAvailable()
  if (meta.hostId && meta.hostId !== 'local') {
    throw new Error('工作区与待删除目录的宿主不一致')
  }
  if (!project && !workspace) {
    return undefined
  }
  if (
    workspace ||
    !project ||
    !isNativeTaskFolder(project, repo, 'local', worktreeId, meta.taskFolderRoot)
  ) {
    throw new Error('无法确认原生任务目录归属，物理容器须先预检')
  }
  // 祖先软链可能把原生路径指向待反推的容器。
  const identity = await assertRealTaskFolderRoot(meta.taskFolderRoot)
  if (!identity || !isOutsideContainerTree(project.rootPath, identity.canonicalRoot)) {
    throw new Error('无法确认原生任务目录归属，物理容器须先预检')
  }
  return undefined
}
