import { useCallback, useSyncExternalStore } from 'react'
import { BoundedMap } from '../../../../../../shared/collections/bounded-map'
import type { Worktree } from '../../../../../../shared/worktree/types'

// Keeps each task's picked repo across sidebar remounts and external repo jumps.
const selectedRepoByTask = new BoundedMap<string, string>({ maxEntries: 128 })
const listenersByTask = new Map<string, Set<() => void>>()

export function taskFolderSourceControlKey(
  worktree: Pick<
    Worktree,
    'runtimeOwnerEnvironmentId' | 'hostId' | 'id' | 'instanceId' | 'taskFolderId'
  >,
  fallbackHostId: string
): string {
  return JSON.stringify([
    worktree.runtimeOwnerEnvironmentId,
    worktree.hostId ?? fallbackHostId,
    worktree.id,
    worktree.instanceId,
    worktree.taskFolderId
  ])
}

export function selectTaskFolderSourceControlRepo(taskKey: string, checkoutPath: string): void {
  if (selectedRepoByTask.get(taskKey) === checkoutPath) {
    return
  }
  selectedRepoByTask.set(taskKey, checkoutPath)
  const listeners = listenersByTask.get(taskKey)
  if (!listeners) {
    return
  }
  for (const listener of listeners) {
    listener()
  }
}

export function useTaskFolderSelectedRepo(taskKey: string): string | null {
  const subscribe = useCallback(
    (listener: () => void) => {
      let listeners = listenersByTask.get(taskKey)
      if (!listeners) {
        listeners = new Set()
        listenersByTask.set(taskKey, listeners)
      }
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          listenersByTask.delete(taskKey)
        }
      }
    },
    [taskKey]
  )
  return useSyncExternalStore(subscribe, () => selectedRepoByTask.get(taskKey) ?? null)
}
