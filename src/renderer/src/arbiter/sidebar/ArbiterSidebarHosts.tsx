import React, { useEffect } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { RemoteFileBrowser } from '@/components/sidebar/host-path-browser/RemoteFileBrowser'
import { WorktreeListShortcutKeyboard } from '@/components/sidebar/worktree-list/navigation/WorktreeListShortcutKeyboard'
import {
  WorktreeListGate,
  type WorktreeListProps
} from '@/components/sidebar/worktree-list/listing/WorktreeListGate'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { ArbiterHostToggle } from './ArbiterSidebarSettingsToggle'
import { ArbiterSidebarShell } from './ArbiterSidebarShell'
import { ArbiterUnmountGuardDialogHost } from '../dialogs/ArbiterUnmountGuardDialog'
import { useArbiterHostId, useArbiterWorkspaceStore } from '../store/use-arbiter-workspace-store'
import { registerArbiterRootPicker } from '../runtime/arbiter-workspace-client'

export function useEnabledHost(): ExecutionHostId | null {
  const hostId = useArbiterHostId()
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
  const hostId = useArbiterHostId()
  const snapshot = useArbiterWorkspaceStore(enabledHost ? null : hostId)
  if (enabledHost) {
    return (
      <WorktreeListShortcutKeyboard>
        <ArbiterSidebarShell key={enabledHost} executionHostId={enabledHost} />
      </WorktreeListShortcutKeyboard>
    )
  }
  const gate = (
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
  if (snapshot && !hostId.startsWith('ssh:')) {
    return (
      <>
        <div className="flex shrink-0 items-center justify-end px-1 py-1">
          <ArbiterHostToggle executionHostId={hostId} toolbar />
        </div>
        {gate}
      </>
    )
  }
  return gate
}

export function DialogHosts(): React.JSX.Element {
  return (
    <>
      <ArbiterRootPickerHost />
      <ArbiterUnmountGuardDialogHost />
    </>
  )
}

function ArbiterRootPickerHost(): React.JSX.Element | null {
  const t = useTranslate()
  const [request, setRequest] = React.useState<{
    environmentId: string
    finish: (path: string | null) => void
  }>()
  useEffect(() => {
    let cancel: (() => void) | undefined
    const unregister = registerArbiterRootPicker(
      (environmentId) =>
        new Promise((resolve) => {
          cancel?.()
          cancel = () => resolve(null)
          setRequest({
            environmentId,
            finish(path) {
              cancel = undefined
              setRequest(undefined)
              resolve(path)
            }
          })
        })
    )
    return () => {
      unregister()
      cancel?.()
    }
  }, [])
  if (!request) {
    return null
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          request.finish(null)
        }
      }}
    >
      <DialogContent size="list" phoneSheet>
        <DialogHeader>
          <DialogTitle>{t('arbiter.sidebar.importRoot', 'Import multi-repo root')}</DialogTitle>
          <DialogDescription>
            {t(
              'arbiter.sidebar.pickRoot',
              'Choose a directory containing multiple repos on the remote host.'
            )}
          </DialogDescription>
        </DialogHeader>
        <RemoteFileBrowser
          key={request.environmentId}
          runtimeEnvironmentId={request.environmentId}
          onSelect={request.finish}
          onCancel={() => request.finish(null)}
        />
      </DialogContent>
    </Dialog>
  )
}
