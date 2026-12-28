import { randomUUID } from 'node:crypto'
import { lstat, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, parse } from 'node:path'
import { homedir } from 'node:os'
import { DEFAULT_BRANCH_TEMPLATE } from '../../shared/arbiter/branch-template'
import type { ArbiterParams, ArbiterResults } from '../../shared/arbiter/ipc-contract'
import type { ArbiterAggregateProject } from '../../shared/arbiter/types'
import { LOCAL_EXECUTION_HOST_ID as LOCAL } from '../../shared/execution-host/execution-host'
import { normalizeRuntimePathForLocalPlatform } from '../../shared/file-access/cross-platform-path'
import { stripWin32LongPathPrefix } from '../../shared/file-access/windows-path-access'
import { getProjectHostSetupWorktreeMeta } from '../../shared/project/host-setup/project-host-setup-lookup'
import type { Repo } from '../../shared/repository/repo-types'
import { isENOENT } from '../filesystem/local-file-io/filesystem-path-containment'
import {
  getFolderWorkspaceInstanceId,
  getFolderWorkspaceRootId,
  mergeFolderWorkspace
} from '../workspaces/catalog/folder-workspace-model'
import { hostWorktreeTargetForRepo } from '../persistence/host-qualified-worktree-meta'
import { getArbiterStore } from './arbiter-workspace-store'
import { scanSourceRepos } from './source-repo-scanner'
import { withWorktreeMutex } from './worktree-mutex'
import { syncWorktreeContainers } from './worktrees-reverse-scanner'
import type { ArbiterContext } from './ipc-handlers'

export async function directory(path: string): Promise<string> {
  if (!isAbsolute(path)) {
    throw new Error('请选择绝对目录路径')
  }
  const canonical = stripWin32LongPathPrefix(await realpath(path))
  if (
    parse(canonical).root === canonical ||
    canonical === homedir() ||
    !(await stat(canonical)).isDirectory()
  ) {
    throw new Error(`不可使用此目录：${canonical}`)
  }
  return canonical
}

export async function matchesAggregateRoot(repoPath: string, rootPath: string): Promise<boolean> {
  // 只解析仓库当前路径，保留导入时记录的真实目录以识别链接改指。
  const actual = stripWin32LongPathPrefix(await realpath(repoPath))
  return (
    normalizeRuntimePathForLocalPlatform(actual, process.platform) ===
    normalizeRuntimePathForLocalPlatform(stripWin32LongPathPrefix(rootPath), process.platform)
  )
}

export async function importAggregateRoot(
  ctx: ArbiterContext,
  params: ArbiterParams['importAggregateRoot'],
  notify: (ctx: ArbiterContext, repoId: string) => void
): Promise<ArbiterResults['importAggregateRoot']> {
  const rootPath = await directory(params.rootPath)
  const marker = await lstat(join(rootPath, '.git')).catch((error: unknown) => {
    if (!isENOENT(error)) {
      throw error
    }
    return null
  })
  if (marker) {
    const repo = await ctx.runtime.addRepo(rootPath, 'git', LOCAL, params.displayName)
    return { repoId: repo.id, discoveredCount: 0, recoveredContainers: 0 }
  }
  const discoveredRepos = await scanSourceRepos(rootPath)
  const repo = await ctx.runtime.addRepo(rootPath, 'folder', LOCAL, params.displayName, {
    preserveExistingKind: true
  })
  if (repo.kind !== 'folder' || !(await matchesAggregateRoot(repo.path, rootPath))) {
    throw new Error('已有项目与聚合根路径或类型不一致')
  }
  return withWorktreeMutex(LOCAL, repo.id, async () => {
    const worktreeId = getFolderWorkspaceRootId(repo)
    const existing = ctx.store.getWorktreeMetaForHost(worktreeId, LOCAL)
    if (existing?.taskFolderRoot) {
      throw new Error('根工作区已绑定物理目录')
    }
    const sidecar = getArbiterStore()
    const existingProject = sidecar.getSnapshot().projects[repo.id]
    const project: ArbiterAggregateProject = {
      ...(existingProject ?? {
        specHub: null,
        branchNaming: {
          specHubTemplate: DEFAULT_BRANCH_TEMPLATE,
          codeRepoTemplate: DEFAULT_BRANCH_TEMPLATE,
          repoOverrides: {}
        },
        repoBaseBranches: {},
        rootWorkspaceDismissed: true
      }),
      repoId: repo.id,
      executionHostId: LOCAL,
      rootPath,
      discoveredRepos,
      lastScannedAt: Date.now()
    }
    if (!existingProject) {
      const instanceId = randomUUID()
      const defaultWorktreeId = getFolderWorkspaceInstanceId(repo, instanceId)
      const now = Date.now()
      const defaultTarget = hostWorktreeTargetForRepo(defaultWorktreeId, repo)
      ctx.store.setWorktreeMeta(defaultTarget, {
        ...getProjectHostSetupWorktreeMeta(ctx.store.getProjectHostSetups(), repo),
        instanceId,
        displayName: '默认',
        displayNameIsPinned: true,
        createdAt: now,
        lastActivityAt: now
      })
      try {
        await sidecar.update((draft) => {
          draft.projects[repo.id] = project
          draft.workspaces[defaultWorktreeId] = {
            repoId: repo.id,
            worktreeId: defaultWorktreeId,
            kind: 'virtual',
            executionHostId: LOCAL,
            isDefault: false,
            subRepoMeta: {}
          }
        })
      } catch (error) {
        ctx.store.removeWorktreeMeta(defaultTarget)
        throw error
      }
    } else {
      await sidecar.update((draft) => {
        draft.projects[repo.id] = project
      })
    }
    try {
      const { recoveredCount } = await syncWorktreeContainers(ctx, repo, project)
      return {
        repoId: repo.id,
        discoveredCount: discoveredRepos.length,
        recoveredContainers: recoveredCount
      }
    } finally {
      // Sidecar 已提交，即使容器反推失败也要在解锁前发布。
      notify(ctx, repo.id)
    }
  })
}

export async function createVirtualWorkspace(
  ctx: ArbiterContext,
  repo: Repo,
  _project: ArbiterAggregateProject,
  { name }: ArbiterParams['createVirtualWorkspace']
): Promise<ArbiterResults['createVirtualWorkspace']> {
  const displayName = name.trim()
  if (!displayName) {
    throw new Error('请输入有效的会话分组名称')
  }
  const instanceId = randomUUID()
  const worktreeId = getFolderWorkspaceInstanceId(repo, instanceId)
  const now = Date.now()
  const target = hostWorktreeTargetForRepo(worktreeId, repo)
  const meta = ctx.store.setWorktreeMeta(target, {
    ...getProjectHostSetupWorktreeMeta(ctx.store.getProjectHostSetups(), repo),
    instanceId,
    displayName,
    displayNameIsPinned: true,
    createdAt: now,
    lastActivityAt: now
  })
  try {
    await getArbiterStore().update((draft) => {
      draft.workspaces[worktreeId] = {
        repoId: repo.id,
        worktreeId,
        kind: 'virtual',
        executionHostId: LOCAL,
        isDefault: false,
        subRepoMeta: {}
      }
    })
  } catch (error) {
    ctx.store.removeWorktreeMeta(target)
    throw error
  }
  return { worktree: mergeFolderWorkspace(repo, worktreeId, meta) }
}
