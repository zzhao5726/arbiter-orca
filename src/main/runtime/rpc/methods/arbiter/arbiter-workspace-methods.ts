import type { ArbiterParams } from '../../../../../shared/arbiter/ipc-contract'
import { arbiterParamsSchemas } from '../../../../../shared/arbiter/rpc-params'
import { defineMethod, notShared } from '../../core'

function arbiterMethod<K extends keyof ArbiterParams>(method: K) {
  return defineMethod({
    name: `arbiterWorkspaces.${method}` as const,
    ...notShared(method === 'updateGlobalConfig' ? 'settings-write' : 'workspace'),
    callers: { phone: 'refused', teammate: 'refused' },
    params: arbiterParamsSchemas[method],
    handler: async (params, { runtime }) => {
      const { invokeArbiterRpc } = await import('../../../../arbiter/ipc-handlers')
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: defineMethod parses with this exact method’s schema.
      return invokeArbiterRpc(runtime, method, params as ArbiterParams[K])
    }
  })
}

export const ARBITER_WORKSPACE_METHODS = [
  arbiterMethod('getSnapshot'),
  arbiterMethod('updateGlobalConfig'),
  arbiterMethod('importAggregateRoot'),
  arbiterMethod('rescanSourceRepos'),
  arbiterMethod('syncWorktreeContainers'),
  arbiterMethod('updateProjectConfig'),
  arbiterMethod('createVirtualWorkspace'),
  arbiterMethod('previewBranchNames'),
  arbiterMethod('createPhysicalWorkspace'),
  arbiterMethod('attachSubRepos'),
  arbiterMethod('setPrimaryRepo'),
  arbiterMethod('precheckDetachSubRepo'),
  arbiterMethod('detachSubRepo'),
  arbiterMethod('precheckRemoveContainer'),
  arbiterMethod('removePhysicalContainer')
] as const
