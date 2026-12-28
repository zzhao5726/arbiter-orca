import { useCallback, useSyncExternalStore } from 'react'
import { getPairedWebClientEnvironmentId } from '@/app-shell/platform/paired-web-client-host'
import { useTranslate } from '@/i18n/use-translate'
import {
  EXECUTION_HOST_LABEL_FIELDS,
  selectExecutionHostDisplayLabel
} from '@/runtime/hosts/display/execution-host-display-label'
import { useAppStore } from '@/store/index'
import { useShallow } from '@/store/shallow'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type { ArbiterAggregateProject, ArbiterSnapshot } from '../../../../shared/arbiter/types'
import { getVisibleSidebarHostIds } from '../../../../shared/sidebar-list/hosts/host-filtering'
import {
  canonicalExecutionHostId,
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import {
  importArbiterRootPath,
  readArbiterSnapshot,
  subscribeArbiterWorkspacesChanged
} from '../runtime/arbiter-workspace-client'

type HostStore = {
  snapshot: ArbiterSnapshot | null
  listeners: Set<() => void>
  refresh: () => Promise<void>
}

const stores = new Map<ExecutionHostId, HostStore>()
let stop: (() => void) | undefined

function catalogHostId(runtimeEnvironments: readonly { id: string }[]): ExecutionHostId {
  const paired = getPairedWebClientEnvironmentId({ runtimeEnvironments })
  return paired ? toRuntimeExecutionHostId(paired) : LOCAL_EXECUTION_HOST_ID
}

export function useArbiterCatalogHostId(): ExecutionHostId {
  return useAppStoreKey('runtimeEnvironments', catalogHostId)
}

export function useArbiterHostLabel(hostId: ExecutionHostId): string {
  const t = useTranslate()
  return useAppStoreFields(EXECUTION_HOST_LABEL_FIELDS, (state) =>
    selectExecutionHostDisplayLabel(state, hostId, { t })
  )
}

export function useArbiterAddProjectHostId(): ExecutionHostId | null {
  return useAppStoreFields(
    [
      'visibleWorkspaceHostIds',
      'workspaceHostScope',
      'activeWorkspaceExecutionHostId',
      'activeRepoId',
      'repos'
    ],
    (state) => {
      const visible = getVisibleSidebarHostIds(
        state.visibleWorkspaceHostIds,
        state.workspaceHostScope
      )
      let active = state.activeWorkspaceExecutionHostId
      if (!active && state.activeRepoId) {
        const matches = state.repos.filter((repo) => repo.id === state.activeRepoId)
        if (matches.length === 1) {
          active = getRepoExecutionHostId(matches[0])
        }
      }
      if (visible?.length) {
        return active && visible.includes(active) ? active : visible[0]
      }
      // 未筛选且当前为本地时，保留原生的默认 WSL 和焦点主机选择。
      return active && active !== LOCAL_EXECUTION_HOST_ID ? active : null
    }
  )
}

export function getArbiterSnapshot(executionHostId: ExecutionHostId): ArbiterSnapshot | null {
  const hostId = canonicalExecutionHostId(executionHostId)
  return hostId ? (stores.get(hostId)?.snapshot ?? null) : null
}

export function applyArbiterProjectSnapshot(
  executionHostId: ExecutionHostId,
  project: ArbiterAggregateProject
): void {
  const hostId = canonicalExecutionHostId(executionHostId)
  if (!hostId) {
    return
  }
  const store = stores.get(hostId)
  if (!store?.snapshot) {
    return
  }
  store.snapshot = {
    ...store.snapshot,
    projects: { ...store.snapshot.projects, [project.repoId]: project }
  }
  store.listeners.forEach((listener) => listener())
}

export async function isArbiterSidebarEnabledForHost(
  executionHostId: ExecutionHostId | null | undefined
): Promise<boolean> {
  const hostId = canonicalExecutionHostId(executionHostId)
  if (!hostId || hostId.startsWith('ssh:')) {
    return false
  }
  const catalog = catalogHostId(useAppStore.getState().runtimeEnvironments)
  const sidebar = getArbiterSnapshot(catalog) ?? (await readArbiterSnapshot(catalog))
  if (!sidebar?.featureFlags.sidebarEnabled || catalog === hostId) {
    return sidebar?.featureFlags.sidebarEnabled ?? false
  }
  const target = getArbiterSnapshot(hostId) ?? (await readArbiterSnapshot(hostId))
  return target?.featureFlags.sidebarEnabled ?? false
}

export async function tryImportArbiterRootPath(
  executionHostId: ExecutionHostId,
  rootPath: string,
  isCurrent: () => boolean
): Promise<string | null> {
  if (!(await isArbiterSidebarEnabledForHost(executionHostId)) || !isCurrent()) {
    return null
  }
  return importArbiterRootPath(executionHostId, rootPath, isCurrent)
}

function createStore(executionHostId: ExecutionHostId): HostStore {
  let reading = false
  let pending = false
  const refresh = async (): Promise<void> => {
    if (reading) {
      pending = true
      return
    }
    reading = true
    do {
      pending = false
      try {
        const snapshot = await readArbiterSnapshot(executionHostId, true)
        if (!pending && stores.get(executionHostId) === store) {
          store.snapshot = snapshot
          store.listeners.forEach((listener) => listener())
        }
      } catch (error) {
        console.warn('[arbiter] 读取工作空间快照失败', executionHostId, error)
      }
    } while (pending && stores.get(executionHostId) === store)
    reading = false
  }
  const store: HostStore = { snapshot: null, listeners: new Set(), refresh }
  stores.set(executionHostId, store)
  stop ??= subscribeArbiterWorkspacesChanged((event) => {
    const hostId = canonicalExecutionHostId(event.executionHostId)
    if (hostId) {
      void stores.get(hostId)?.refresh()
    }
  })
  void refresh()
  return store
}

function subscribeHost(executionHostId: ExecutionHostId | null, listener: () => void): () => void {
  const hostId = canonicalExecutionHostId(executionHostId)
  if (!hostId || hostId.startsWith('ssh:')) {
    return () => {}
  }
  const store = stores.get(hostId) ?? createStore(hostId)
  store.listeners.add(listener)
  return () => {
    store.listeners.delete(listener)
    if (!store.listeners.size) {
      stores.delete(hostId)
      if (!stores.size) {
        stop?.()
        stop = undefined
      }
    }
  }
}

export function useArbiterProjectSnapshots(
  hosts: readonly ExecutionHostId[]
): ReadonlyMap<ExecutionHostId, ArbiterSnapshot | null> {
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = hosts.map((host) => subscribeHost(host, listener))
      return () => stops.forEach((unsubscribe) => unsubscribe())
    },
    [hosts]
  )
  const read = useShallow(
    (ids: readonly ExecutionHostId[]) =>
      new Map(ids.map((id) => [id, getArbiterSnapshot(id)] as const))
  )
  return useSyncExternalStore(subscribe, () => read(hosts))
}

export function useArbiterWorkspaceStore(
  executionHostId: ExecutionHostId | null
): ArbiterSnapshot | null {
  const subscribe = useCallback(
    (listener: () => void) => subscribeHost(executionHostId, listener),
    [executionHostId]
  )
  return useSyncExternalStore(subscribe, () =>
    executionHostId ? getArbiterSnapshot(executionHostId) : null
  )
}
