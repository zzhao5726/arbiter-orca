import { physicalWorkspaceOf } from '../../shared/workspace/identity/person-workspace-key'
import { onPtyUnregistered } from '../memory/pty-registry'
import {
  getStructuredAgentSessionHost,
  onStructuredAgentSessionHostChanged
} from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getArbiterStore } from './arbiter-workspace-store'
import { cleanupPendingContainer } from './container-ops'
import { notifyArbiterChange, type ArbiterContext } from './ipc-handlers'
import { withWorktreeMutex } from './worktree-mutex'

export function createArbiterPendingCleanupObserver(ctx: ArbiterContext): { dispose(): void } {
  const timers = new Map<string, ReturnType<typeof setTimeout>>()
  let disposed = false

  function scheduleCheck(id: string | null | undefined): void {
    if (disposed || !id) {
      return
    }
    const worktreeId = physicalWorkspaceOf(id)
    const workspace = getArbiterStore().getSnapshot().workspaces[worktreeId]
    if (workspace?.kind !== 'physical' || workspace.emptyCleanupState !== 'pending_cleanup') {
      return
    }
    const { repoId } = workspace
    clearTimeout(timers.get(worktreeId))
    const timer = setTimeout(() => {
      timers.delete(worktreeId)
      void withWorktreeMutex('local', repoId, () =>
        withWorktreeMutex('local', worktreeId, async () => {
          if (!disposed && (await cleanupPendingContainer(ctx, worktreeId))) {
            notifyArbiterChange(ctx, repoId, worktreeId)
          }
        })
      ).catch((error) => console.warn('[arbiter] pending cleanup failed', worktreeId, error))
    }, 250)
    timers.set(worktreeId, timer)
  }

  const stopExit = ctx.runtime.onAnyPtyExit(({ worktreeId }) => scheduleCheck(worktreeId))
  const stopUnregister = onPtyUnregistered(({ worktreeId }) => scheduleCheck(worktreeId))
  let stopStatus: (() => void) | undefined
  function watchHost(): void {
    stopStatus?.()
    const host = getStructuredAgentSessionHost()
    if (!host) {
      stopStatus = undefined
      return
    }
    // removed 事件到达时，会话记录可能已从存储中删除。
    const locations = new Map<string, string>()
    const workspaceFor = (id: string): string | undefined =>
      host.deps.store.getConversation(id)?.location.workspaceId ?? locations.get(id)
    stopStatus = host.subscribeStatus({
      id: 'arbiter-pending-cleanup',
      emit(event) {
        if (event.type === 'removed') {
          for (const id of event.sessionIds) {
            scheduleCheck(workspaceFor(id))
            locations.delete(id)
          }
        } else if (event.type === 'snapshot') {
          for (const session of event.sessions) {
            locations.set(session.sessionId, session.workspaceId)
          }
        } else if (event.type === 'status') {
          const { sessionId, workspaceId, hostExecutionOwned } = event.session
          locations.set(sessionId, workspaceId)
          if (!hostExecutionOwned) {
            scheduleCheck(workspaceFor(sessionId))
          }
        }
      }
    })
  }
  const stopHost = onStructuredAgentSessionHostChanged(watchHost)
  watchHost()

  return {
    dispose() {
      disposed = true
      stopExit()
      stopUnregister()
      stopHost()
      stopStatus?.()
      for (const timer of timers.values()) {
        clearTimeout(timer)
      }
      timers.clear()
    }
  }
}
