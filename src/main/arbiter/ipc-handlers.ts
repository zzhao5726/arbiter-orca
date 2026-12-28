import { realpath } from 'node:fs/promises'
import type { IpcMain } from 'electron'
import type { ArbiterParams, ArbiterResults } from '../../shared/arbiter/ipc-contract'
import { arbiterParamsSchemas } from '../../shared/arbiter/rpc-params'
import type { ArbiterAggregateProject } from '../../shared/arbiter/types'
import { LOCAL_EXECUTION_HOST_ID as LOCAL } from '../../shared/execution-host/execution-host'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import type { Repo } from '../../shared/repository/repo-types'
import { composeWorktreeHostIdentity } from '../../shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '../../shared/worktree/id'
import { workspaceMetadataSetRow } from '../../shared/worktree/metadata/workspace-metadata-set'
import { getStoreAllowedRootsCache } from '../filesystem/access/allowed-roots-cache'
import { registerWorktreeRootsForRepo } from '../workspaces/authorized-roots/registered-worktree-roots-cache'
import { notifyWorktreesChanged } from '../workspaces/catalog/worktree-change-notifications'
import { readAllWorktreeMetaForRepo } from '../persistence/host-qualified-worktree-meta'
import type { Store } from '../persistence/loading-store/store'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { getArbiterStore } from './arbiter-workspace-store'
import {
  attachSubRepos,
  createPhysicalWorkspace,
  detachSubRepo,
  previewBranchNames,
  removePhysicalContainer,
  setPrimaryRepo
} from './container-ops'
import { validateContainerName } from './path-safety'
import { scanSourceRepos } from './source-repo-scanner'
import { precheckDetachSubRepo, precheckRemoveContainer } from './unmount-guard'
import { withWorktreeMutex } from './worktree-mutex'
import { syncWorktreeContainers } from './worktrees-reverse-scanner'
import { directory, createVirtualWorkspace, importAggregateRoot } from './aggregate-project'

export type ArbiterContext = { store: Store; runtime: OrcaRuntimeService }
type Method = keyof ArbiterParams
type Handlers = {
  [K in Method]: (ctx: ArbiterContext, params: ArbiterParams[K]) => Promise<ArbiterResults[K]>
}
const contexts = new WeakMap<OrcaRuntimeService, ArbiterContext>()

export function notifyArbiterChange(
  { store, runtime }: ArbiterContext,
  repoId?: string,
  worktreeId?: string
): void {
  const repo = repoId && store.getRepoForHost(repoId, LOCAL)
  if (repo && repo.kind === 'folder' && getArbiterStore().getSnapshot().projects[repo.id]) {
    const cache = getStoreAllowedRootsCache(store)
    if (cache) {
      cache.revision++
      cache.cached = null
    }
    const metadata = readAllWorktreeMetaForRepo(store, repo)
    const roots = Object.values(metadata).flatMap((row) =>
      row.taskFolderRoot
        ? [
            row.taskFolderRoot,
            ...(row.taskFolderMembers ?? []).map((member) => member.checkoutPath)
          ]
        : []
    )
    registerWorktreeRootsForRepo(store, repo, [repo.path, ...roots])
    runtime.invalidateResolvedWorktreeCache()
    notifyWorktreesChanged(null, repo.id)
    runtime.notifyWorktreesChanged(repo.id, { invalidateGitScans: false })
    if (worktreeId && metadata[worktreeId]) {
      runtime.publishWorkspaceMetadataSet({
        kind: 'set',
        domain: 'workspaceMetadata',
        hostId: LOCAL,
        ...store.parts.scheduling.advanceWorkspaceMetadataCursor(),
        id: composeWorktreeHostIdentity(LOCAL, worktreeId),
        repoId: repo.id,
        worktreeId,
        row: workspaceMetadataSetRow(metadata[worktreeId])
      })
    }
  }
  runtime.notifyArbiterWorkspacesChanged({ repoId, worktreeId })
}

function inProject<
  P extends { repoId: string } | { worktreeId: string },
  R extends ArbiterResults[Method]
>(
  run: (ctx: ArbiterContext, repo: Repo, project: ArbiterAggregateProject, params: P) => Promise<R>,
  readOnly = false
): (ctx: ArbiterContext, params: P) => Promise<R> {
  return (ctx, params) => {
    const worktreeId = 'worktreeId' in params ? params.worktreeId : undefined
    const repoId = 'repoId' in params ? params.repoId : getRepoIdFromWorktreeId(params.worktreeId)
    if (worktreeId === repoId) {
      throw new Error('无效的工作区标识')
    }
    const execute = async (): Promise<R> => {
      const repo = ctx.store.getRepoForHost(repoId, LOCAL)
      const snapshot = getArbiterStore().getSnapshot()
      const project = snapshot.projects[repoId]
      if (
        repo?.kind !== 'folder' ||
        project?.repoId !== repoId ||
        normalizeRuntimePathForComparison(await realpath(repo.path)) !==
          normalizeRuntimePathForComparison(project.rootPath)
      ) {
        throw new Error('聚合根未注册或路径已变更')
      }
      if (worktreeId) {
        const workspace = snapshot.workspaces[worktreeId]
        if (workspace?.repoId !== repoId || workspace.kind !== 'physical') {
          throw new Error('物理工作区未注册')
        }
      }
      if (readOnly) {
        return run(ctx, repo, project, params)
      }
      let changedId = worktreeId
      try {
        const result = await run(ctx, repo, project, params)
        if ('worktree' in result && result.worktree) {
          changedId = result.worktree.id
        }
        return result
      } finally {
        // A later member can fail revalidation after an earlier checkout was removed.
        notifyArbiterChange(ctx, repoId, changedId)
      }
    }
    return withWorktreeMutex(LOCAL, repoId, () =>
      worktreeId ? withWorktreeMutex(LOCAL, worktreeId, execute) : execute()
    )
  }
}

const handlers: Handlers = {
  async getSnapshot() {
    return getArbiterStore().getSnapshot()
  },
  async updateGlobalConfig(ctx, { sidebarEnabled, disableImplicitSymlinks }) {
    const sidecar = getArbiterStore()
    await sidecar.update(({ featureFlags }) => {
      if (sidebarEnabled !== undefined) {
        featureFlags.sidebarEnabled = sidebarEnabled
      }
      if (disableImplicitSymlinks !== undefined) {
        featureFlags.disableImplicitSymlinks = disableImplicitSymlinks
      }
    })
    notifyArbiterChange(ctx)
    return sidecar.getSnapshot().featureFlags
  },
  importAggregateRoot: (ctx, params) => importAggregateRoot(ctx, params, notifyArbiterChange),
  rescanSourceRepos: inProject(async (_ctx, repo, project) => {
    const discoveredRepos = await scanSourceRepos(project.rootPath, project.discoveredRepos)
    await getArbiterStore().update(({ projects }) => {
      projects[repo.id] = { ...project, discoveredRepos, lastScannedAt: Date.now() }
    })
    return { discoveredRepos }
  }),
  syncWorktreeContainers: inProject(syncWorktreeContainers),
  updateProjectConfig: inProject(
    async (_ctx, repo, project, params: ArbiterParams['updateProjectConfig']) => {
      const updated = { ...project }
      if (params.specHub !== undefined) {
        if (params.specHub?.repoName) {
          validateContainerName(params.specHub.repoName)
        }
        updated.specHub = params.specHub && {
          ...params.specHub,
          path: await directory(params.specHub.path)
        }
      }
      if (params.branchNaming) {
        updated.branchNaming = params.branchNaming
      }
      if (params.repoBaseBranches) {
        updated.repoBaseBranches = params.repoBaseBranches
      }
      await getArbiterStore().update(({ projects }) => {
        projects[repo.id] = updated
      })
      return updated
    }
  ),
  createVirtualWorkspace: inProject(createVirtualWorkspace),
  previewBranchNames: inProject(previewBranchNames, true),
  createPhysicalWorkspace: inProject(createPhysicalWorkspace),
  attachSubRepos: inProject(attachSubRepos),
  setPrimaryRepo: inProject(setPrimaryRepo),
  precheckDetachSubRepo: inProject(precheckDetachSubRepo, true),
  detachSubRepo: inProject(detachSubRepo),
  precheckRemoveContainer: inProject(precheckRemoveContainer, true),
  removePhysicalContainer: inProject(removePhysicalContainer)
}

export function bindArbiterContext(store: Store, runtime: OrcaRuntimeService): () => void {
  const ctx = { store, runtime }
  const sidecar = getArbiterStore()
  contexts.set(runtime, ctx)
  for (const repoId of Object.keys(sidecar.getSnapshot().projects)) {
    if (!store.getRepoForHost(repoId, LOCAL)) {
      continue
    }
    void handlers
      .syncWorktreeContainers(ctx, { repoId })
      .catch((error: unknown) => console.warn('[arbiter] syncWorktreeContainers', repoId, error))
  }
  return () => {
    contexts.delete(runtime)
  }
}

export async function invokeArbiterRpc<K extends Method>(
  runtime: OrcaRuntimeService,
  method: K,
  params: ArbiterParams[K]
): Promise<ArbiterResults[K]> {
  const host = params.executionHostId ?? LOCAL
  if (host.startsWith('ssh:')) {
    throw new SshHostNotServedError(host.slice(4), '请切换至本地或远端 Runtime')
  }
  if (host !== LOCAL) {
    throw new Error('禁止跨宿主机中继工作区操作')
  }
  const ctx = contexts.get(runtime)
  if (!ctx) {
    throw new Error('runtime_unavailable')
  }
  if (method !== 'getSnapshot') {
    getArbiterStore().assertAvailable()
  }
  return handlers[method](ctx, params)
}

export function registerArbiterWorkspaceHandlers(
  ipcMain: IpcMain,
  runtime: OrcaRuntimeService
): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the static schema table defines Method.
  for (const method of Object.keys(arbiterParamsSchemas) as Method[]) {
    ipcMain.handle(`arbiterWorkspaces:${method}`, (_event, raw: unknown) =>
      invokeArbiterRpc(runtime, method, arbiterParamsSchemas[method].parse(raw))
    )
  }
}
