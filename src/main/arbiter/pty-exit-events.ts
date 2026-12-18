import { RuntimeTerminalWorkerModelWait } from '../runtime/terminal/lifecycle/terminal-worker-model-wait'
import type { RuntimePtyWorktreeRecord } from '../runtime/terminal/records/runtime-terminal-state-records'

type PtyExitListener = (event: { ptyId: string; worktreeId: string }) => void

export abstract class RuntimeWithPtyExitEvents extends RuntimeTerminalWorkerModelWait {
  private readonly anyPtyExitListeners = new Set<PtyExitListener>()

  onAnyPtyExit(listener: PtyExitListener): () => void {
    this.anyPtyExitListeners.add(listener)
    return () => {
      this.anyPtyExitListeners.delete(listener)
    }
  }

  protected emitAnyPtyExit(pty: RuntimePtyWorktreeRecord | undefined): void {
    if (!pty) {
      return
    }
    const { ptyId, worktreeId } = pty
    for (const listener of this.anyPtyExitListeners) {
      listener({ ptyId, worktreeId })
    }
  }
}
