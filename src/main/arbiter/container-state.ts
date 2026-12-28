import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ArbiterWorkspaceExt, TaskFolderMemberCheckout } from '../../shared/arbiter/types'
import { getProjectHostSetupWorktreeMeta } from '../../shared/project/host-setup/project-host-setup-lookup'
import type { TaskFolderRecord } from '../../shared/project/task-folder/task-folder-types'
import type { Repo } from '../../shared/repository/repo-types'
import type { WorktreeMeta } from '../../shared/worktree/meta-types'
import { mergeFolderWorkspace } from '../workspaces/catalog/folder-workspace-model'
import { hostWorktreeTargetForRepo } from '../persistence/host-qualified-worktree-meta'
import { getArbiterStore } from './arbiter-workspace-store'
import type { ArbiterContext } from './ipc-handlers'
import { assertContained } from './path-safety'

export const manifestName = '.orca-task-folder.json'
export type Workspace = {
  ext: ArbiterWorkspaceExt
  root: string
  members: TaskFolderMemberCheckout[]
  meta: Pick<
    WorktreeMeta,
    | 'instanceId'
    | 'displayName'
    | 'displayNameIsPinned'
    | 'createdAt'
    | 'taskFolderId'
    | 'projectId'
  >
}

export async function writeManifest(workspace: Workspace): Promise<void> {
  const { root, meta, ext, members } = workspace
  await assertContained(path.dirname(path.dirname(root)), root)
  const now = Date.now()
  const record: TaskFolderRecord = {
    id: meta.taskFolderId!,
    projectId: meta.projectId ?? ext.repoId,
    taskRootPath: root,
    branchName: ext.changeSlug || path.basename(root),
    members,
    extraRoots: [],
    linkedRootEntries: [],
    createdAt: meta.createdAt ?? now,
    updatedAt: now
  }
  const file = path.join(root, manifestName)
  const temp = `${file}.${randomUUID()}`
  try {
    await fs.writeFile(temp, `${JSON.stringify(record, null, 2)}\n`, { flag: 'wx' })
    await fs.rename(temp, file)
  } catch (error) {
    await fs.rm(temp, { force: true })
    throw error
  }
}

export async function persist(ctx: ArbiterContext, repo: Repo, workspace: Workspace) {
  const { ext, members, meta } = workspace
  const target = hostWorktreeTargetForRepo(ext.worktreeId, repo)
  const saved = ctx.store.setWorktreeMeta(target, {
    ...getProjectHostSetupWorktreeMeta(ctx.store.getProjectHostSetups(), repo),
    instanceId: meta.instanceId,
    displayName: meta.displayName,
    ...(meta.displayNameIsPinned !== undefined
      ? { displayNameIsPinned: meta.displayNameIsPinned }
      : {}),
    createdAt: meta.createdAt,
    lastActivityAt: Date.now(),
    taskFolderId: meta.taskFolderId,
    taskFolderRoot: workspace.root,
    taskFolderMembers: members
  })
  await getArbiterStore().update((draft) => {
    draft.workspaces[ext.worktreeId] = ext
  })
  await writeManifest(workspace)
  return mergeFolderWorkspace(repo, ext.worktreeId, saved)
}
