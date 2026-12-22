import { ipcRenderer } from 'electron'
import type {
  ArbiterWorkspaceApi,
  ArbiterWorkspacesChanged
} from '../../../shared/arbiter/ipc-contract'
import { subscribeToIpc } from '../subscribe-to-ipc'

export const arbiterWorkspacesApi: ArbiterWorkspaceApi = {
  getSnapshot: (params) => ipcRenderer.invoke('arbiterWorkspaces:getSnapshot', params),
  updateGlobalConfig: (params) =>
    ipcRenderer.invoke('arbiterWorkspaces:updateGlobalConfig', params),
  importAggregateRoot: (params) =>
    ipcRenderer.invoke('arbiterWorkspaces:importAggregateRoot', params),
  rescanSourceRepos: (params) => ipcRenderer.invoke('arbiterWorkspaces:rescanSourceRepos', params),
  syncWorktreeContainers: (params) =>
    ipcRenderer.invoke('arbiterWorkspaces:syncWorktreeContainers', params),
  updateProjectConfig: (params) =>
    ipcRenderer.invoke('arbiterWorkspaces:updateProjectConfig', params),
  createVirtualWorkspace: (params) =>
    ipcRenderer.invoke('arbiterWorkspaces:createVirtualWorkspace', params),
  previewBranchNames: (params) =>
    ipcRenderer.invoke('arbiterWorkspaces:previewBranchNames', params),
  createPhysicalWorkspace: (params) =>
    ipcRenderer.invoke('arbiterWorkspaces:createPhysicalWorkspace', params),
  attachSubRepos: (params) => ipcRenderer.invoke('arbiterWorkspaces:attachSubRepos', params),
  setPrimaryRepo: (params) => ipcRenderer.invoke('arbiterWorkspaces:setPrimaryRepo', params),
  precheckDetachSubRepo: (params) =>
    ipcRenderer.invoke('arbiterWorkspaces:precheckDetachSubRepo', params),
  detachSubRepo: (params) => ipcRenderer.invoke('arbiterWorkspaces:detachSubRepo', params),
  precheckRemoveContainer: (params) =>
    ipcRenderer.invoke('arbiterWorkspaces:precheckRemoveContainer', params),
  removePhysicalContainer: (params) =>
    ipcRenderer.invoke('arbiterWorkspaces:removePhysicalContainer', params),
  onChanged: (callback) =>
    subscribeToIpc('arbiterWorkspaces:changed', (_event, payload: ArbiterWorkspacesChanged) =>
      callback(payload)
    )
}
