import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { appStoreActions } from '@/store/actions'
import { hostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { createWorktreeIdentity } from '../../../../shared/worktree/identity'
import type {
  ArbiterParams,
  ArbiterResults,
  ArbiterWorkspaceApi,
  ArbiterWorkspacesChanged
} from '../../../../shared/arbiter/ipc-contract'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'

const changedEvent = 'orca:arbiter-workspaces-changed'

export function emitArbiterWorkspacesChanged(payload: ArbiterWorkspacesChanged): void {
  window.dispatchEvent(new CustomEvent(changedEvent, { detail: payload }))
}

export function subscribeArbiterWorkspacesChanged(
  listener: (payload: ArbiterWorkspacesChanged) => void
): () => void {
  const stop = window.api.arbiterWorkspaces?.onChanged((payload) =>
    listener({ ...payload, executionHostId: LOCAL_EXECUTION_HOST_ID })
  )
  const receive = (event: Event): void => {
    if (event instanceof CustomEvent) {
      listener(event.detail)
    }
  }
  window.addEventListener(changedEvent, receive)
  return () => {
    window.removeEventListener(changedEvent, receive)
    stop?.()
  }
}

export class SshHostNotServedError extends Error {
  readonly code = 'ssh_host_not_served'
  readonly connectionId: string

  constructor(connectionId: string) {
    super('裸 SSH 宿主不支持聚合工作空间，请切换到本地或 Remote Runtime。')
    this.name = 'SshHostNotServedError'
    this.connectionId = connectionId
  }
}

function resolveHost(executionHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID) {
  const host = parseExecutionHostId(executionHostId)
  if (!host) {
    throw new Error(`无效的执行宿主：${executionHostId}`)
  }
  if (host.kind === 'ssh') {
    throw new SshHostNotServedError(host.targetId)
  }
  return host
}

function qualifyRuntimeResult(
  result: ArbiterResults[keyof ArbiterResults],
  host: { id: ExecutionHostId; environmentId: string }
): void {
  if ('worktree' in result && result.worktree) {
    const { worktree } = result
    worktree.hostId = host.id
    worktree.runtimeOwnerEnvironmentId = host.environmentId
    if (worktree.identity) {
      worktree.identity = createWorktreeIdentity({
        worktreeId: worktree.id,
        executionHostId: host.id,
        instanceId: worktree.identity.instanceId
      })
    }
  }
  if ('branchNaming' in result) {
    result.executionHostId = host.id
  }
  if ('workspace' in result && result.workspace) {
    result.workspace.executionHostId = host.id
  }
  if ('workspaces' in result) {
    for (const project of Object.values(result.projects)) {
      project.executionHostId = host.id
    }
    for (const workspace of Object.values(result.workspaces)) {
      workspace.executionHostId = host.id
    }
  }
}

function route<K extends keyof ArbiterParams>(method: K) {
  return async (params: ArbiterParams[K]): Promise<ArbiterResults[K]> => {
    const host = resolveHost(params.executionHostId)
    if (host.kind === 'local') {
      const api: {
        [M in keyof ArbiterParams]: (input: ArbiterParams[M]) => Promise<ArbiterResults[M]>
      } = window.api.arbiterWorkspaces
      return api[method](params)
    }
    const result = await callRuntimeRpc<ArbiterResults[K]>(
      { kind: 'environment', environmentId: host.environmentId },
      `arbiterWorkspaces.${method}`,
      { ...params, executionHostId: LOCAL_EXECUTION_HOST_ID },
      method === 'getSnapshot' ? { background: true } : { responseTimeoutMs: 300_000 }
    )
    qualifyRuntimeResult(result, host)
    return result
  }
}

function refreshAfterUnmount(
  {
    executionHostId = LOCAL_EXECUTION_HOST_ID,
    worktreeId
  }: ArbiterParams['precheckRemoveContainer'],
  removed: boolean
): void {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  emitArbiterWorkspacesChanged({ executionHostId, repoId, worktreeId })
  if (removed) {
    appStoreActions.purgeWorktreeTerminalState([
      hostWorktreeTarget({ id: worktreeId, hostId: executionHostId })
    ])
    appStoreActions.removeWorkspaceSpaceWorktrees([{ id: worktreeId, executionHostId }])
  }
  void appStoreActions.fetchWorktrees(repoId, {
    executionHostId,
    forceFresh: true,
    requireAuthoritative: true
  })
}

export const arbiterWorkspaceClient: ArbiterWorkspaceApi = {
  getSnapshot: route('getSnapshot'),
  updateGlobalConfig: route('updateGlobalConfig'),
  importAggregateRoot: route('importAggregateRoot'),
  rescanSourceRepos: route('rescanSourceRepos'),
  syncWorktreeContainers: route('syncWorktreeContainers'),
  async updateProjectConfig(params) {
    const project = await route('updateProjectConfig')(params)
    emitArbiterWorkspacesChanged({
      executionHostId: params.executionHostId ?? LOCAL_EXECUTION_HOST_ID,
      repoId: params.repoId
    })
    return project
  },
  createVirtualWorkspace: route('createVirtualWorkspace'),
  previewBranchNames: route('previewBranchNames'),
  createPhysicalWorkspace: route('createPhysicalWorkspace'),
  attachSubRepos: route('attachSubRepos'),
  async setPrimaryRepo(params) {
    const result = await route('setPrimaryRepo')(params)
    emitArbiterWorkspacesChanged({
      executionHostId: params.executionHostId ?? LOCAL_EXECUTION_HOST_ID,
      repoId: getRepoIdFromWorktreeId(params.worktreeId),
      worktreeId: params.worktreeId
    })
    return result
  },
  precheckDetachSubRepo: route('precheckDetachSubRepo'),
  async detachSubRepo(params) {
    const result = await route('detachSubRepo')(params)
    if (!('error' in result)) {
      refreshAfterUnmount(params, result.containerCleaned)
    }
    return result
  },
  precheckRemoveContainer: route('precheckRemoveContainer'),
  async removePhysicalContainer(params) {
    const result = await route('removePhysicalContainer')(params)
    if ('removed' in result && result.removed) {
      refreshAfterUnmount(params, true)
    }
    return result
  },
  onChanged: subscribeArbiterWorkspacesChanged
}

type RootPicker = (environmentId: string) => Promise<string | null>
let pickRemoteRoot: RootPicker | undefined

export function registerArbiterRootPicker(picker: RootPicker): () => void {
  pickRemoteRoot = picker
  return () => {
    pickRemoteRoot = undefined
  }
}

export async function importArbiterRootPath(
  executionHostId: ExecutionHostId,
  rootPath: string
): Promise<void> {
  const host = resolveHost(executionHostId)
  const runtimeEnvironmentId = host.kind === 'runtime' ? host.environmentId : null
  const loadingId = toast.loading(
    translate('arbiter.sidebar.importing', 'Importing aggregate project')
  )
  try {
    const { repoId } = await arbiterWorkspaceClient.importAggregateRoot({
      executionHostId,
      rootPath
    })
    emitArbiterWorkspacesChanged({ executionHostId, repoId })
    await appStoreActions.fetchRepos({ runtimeEnvironmentId, throwOnError: true })
    await appStoreActions.fetchWorktrees(repoId, { executionHostId, forceFresh: true })
  } finally {
    toast.dismiss(loadingId)
  }
}

export async function importArbiterRoot(executionHostId: ExecutionHostId): Promise<boolean> {
  const host = resolveHost(executionHostId)
  const runtimeEnvironmentId = host.kind === 'runtime' ? host.environmentId : null
  let rootPath: string | null
  if (runtimeEnvironmentId) {
    if (!pickRemoteRoot) {
      throw new Error('远端目录选择器尚未就绪。')
    }
    rootPath = await pickRemoteRoot(runtimeEnvironmentId)
  } else {
    rootPath = await window.api.shell.pickDirectory({})
  }
  if (!rootPath) {
    return false
  }
  await importArbiterRootPath(executionHostId, rootPath)
  return true
}
