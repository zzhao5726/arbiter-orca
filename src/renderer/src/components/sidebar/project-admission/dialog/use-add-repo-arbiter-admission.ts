import { toast } from 'sonner'
import {
  importArbiterRoot,
  importArbiterRootPath
} from '@/arbiter/runtime/arbiter-workspace-client'
import { isArbiterSidebarEnabledForHost } from '@/arbiter/store/use-arbiter-workspace-store'
import { getWindowsPathAccess } from '@/lib/files/os-open/windows-path-access'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId,
  type ParsedExecutionHost
} from '../../../../../../shared/execution-host/execution-host'
import {
  wslHostWindowsDriveRefusalForLinuxPath,
  type WslHostWindowsDriveRefusal
} from '../../../../../../shared/remote-runtime/wsl-hosts/wsl-host-windows-drive-refusal'
import { routeAddRepoBrowse } from './add-repo-browse-authority'
import { addRepoBusyLabels } from './add-repo-busy-labels'

async function tryArbiterBrowseAdmission({
  selectedHostId,
  setIsAdding,
  setAddProjectBusyLabel,
  onImported
}: {
  selectedHostId: ExecutionHostId | null
  setIsAdding: (adding: boolean) => void
  setAddProjectBusyLabel: (label: string | null) => void
  onImported: () => void
}): Promise<boolean> {
  if (!selectedHostId || !(await isArbiterSidebarEnabledForHost(selectedHostId))) {
    return false
  }
  setIsAdding(true)
  setAddProjectBusyLabel(addRepoBusyLabels.chooseFolder())
  try {
    if (await importArbiterRoot(selectedHostId)) {
      onImported()
    }
  } catch (error) {
    toast.error(extractIpcErrorMessage(error, String(error)))
  } finally {
    setIsAdding(false)
    setAddProjectBusyLabel(null)
  }
  return true
}

async function tryArbiterServerPathAdmission({
  selectedHostId,
  selectedRuntimeEnvironmentId,
  serverPath,
  setIsAdding,
  onWindowsDriveRefusal,
  onImported
}: {
  selectedHostId: ExecutionHostId | null
  selectedRuntimeEnvironmentId: string | null
  serverPath: string
  setIsAdding: (adding: boolean) => void
  onWindowsDriveRefusal: (refusal: WslHostWindowsDriveRefusal) => void
  onImported: () => void
}): Promise<boolean> {
  const trimmed = serverPath.trim()
  if (!trimmed || !selectedHostId || !(await isArbiterSidebarEnabledForHost(selectedHostId))) {
    return false
  }
  if (
    selectedRuntimeEnvironmentId &&
    getWindowsPathAccess(toRuntimeExecutionHostId(selectedRuntimeEnvironmentId))
  ) {
    const refusal = wslHostWindowsDriveRefusalForLinuxPath(trimmed)
    if (refusal) {
      onWindowsDriveRefusal(refusal)
      return true
    }
  }
  setIsAdding(true)
  try {
    await importArbiterRootPath(selectedHostId, trimmed)
    onImported()
  } catch (error) {
    toast.error(extractIpcErrorMessage(error, String(error)))
  } finally {
    setIsAdding(false)
  }
  return true
}

export function useAddRepoArbiterAdmission({
  hostSelection,
  serverPath,
  setIsAdding,
  setAddProjectBusyLabel,
  onWindowsDriveRefusal,
  closeModal,
  resetState,
  handleBrowse,
  clearPrefilledServerPath,
  setStep,
  browseWslHost,
  handleAddServerPath
}: {
  hostSelection: {
    selectedHostId: ExecutionHostId | null
    selectedParsedHost: ParsedExecutionHost | null
  }
  serverPath: string
  setIsAdding: (adding: boolean) => void
  setAddProjectBusyLabel: (label: string | null) => void
  onWindowsDriveRefusal: (refusal: WslHostWindowsDriveRefusal) => void
  closeModal: () => void
  resetState: () => void
  handleBrowse: () => Promise<void>
  clearPrefilledServerPath: () => void
  setStep: (step: 'server-path') => void
  browseWslHost?: (() => void) | null
  handleAddServerPath: (kind: 'git' | 'folder') => Promise<void>
}): {
  onBrowse: () => void
  onAddServerPath: (kind: 'git' | 'folder') => void
} {
  const onImported = (): void => {
    closeModal()
    resetState()
  }

  const selectedRuntimeEnvironmentId =
    hostSelection.selectedParsedHost?.kind === 'runtime'
      ? hostSelection.selectedParsedHost.environmentId
      : null

  return {
    onBrowse: () => {
      void tryArbiterBrowseAdmission({
        selectedHostId: hostSelection.selectedHostId,
        setIsAdding,
        setAddProjectBusyLabel,
        onImported
      }).then((handled) => {
        if (!handled) {
          routeAddRepoBrowse(hostSelection.selectedParsedHost, {
            browseLocal: () => void handleBrowse(),
            browseRuntime: () => {
              clearPrefilledServerPath()
              setStep('server-path')
            },
            browseWslHost
          })
        }
      })
    },
    onAddServerPath: (kind) => {
      void tryArbiterServerPathAdmission({
        selectedHostId: hostSelection.selectedHostId,
        selectedRuntimeEnvironmentId,
        serverPath,
        setIsAdding,
        onWindowsDriveRefusal,
        onImported
      }).then((handled) => {
        if (!handled) {
          void handleAddServerPath(kind)
        }
      })
    }
  }
}
