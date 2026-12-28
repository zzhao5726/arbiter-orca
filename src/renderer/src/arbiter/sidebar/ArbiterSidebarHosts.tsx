import { WorktreeListShortcutKeyboard } from '@/components/sidebar/worktree-list/navigation/WorktreeListShortcutKeyboard'
import {
  WorktreeListGate,
  type WorktreeListProps
} from '@/components/sidebar/worktree-list/listing/WorktreeListGate'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { ArbiterSidebarShell } from './ArbiterSidebarShell'
import {
  useArbiterCatalogHostId,
  useArbiterWorkspaceStore
} from '../store/use-arbiter-workspace-store'

export { ArbiterUnmountGuardDialogHost as DialogHosts } from '../dialogs/ArbiterUnmountGuardDialog'

export function useEnabledHost(): ExecutionHostId | null {
  const hostId = useArbiterCatalogHostId()
  return useArbiterWorkspaceStore(hostId)?.featureFlags.sidebarEnabled ? hostId : null
}

export function WorkspaceList({
  enabledHost,
  workspaceBoardAvailable,
  onWorkspaceBoardDragPreviewStart,
  onWorkspaceBoardDragPreviewCommit,
  onWorkspaceBoardDragPreviewCancel,
  ...props
}: WorktreeListProps & {
  enabledHost: ExecutionHostId | null
  workspaceBoardAvailable: boolean
}): React.JSX.Element {
  if (enabledHost) {
    return (
      <WorktreeListShortcutKeyboard>
        <ArbiterSidebarShell />
      </WorktreeListShortcutKeyboard>
    )
  }
  return (
    <WorktreeListGate
      {...props}
      {...(workspaceBoardAvailable
        ? {
            onWorkspaceBoardDragPreviewStart,
            onWorkspaceBoardDragPreviewCommit,
            onWorkspaceBoardDragPreviewCancel
          }
        : {})}
    />
  )
}
