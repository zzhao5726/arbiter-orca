import { toast } from 'sonner'
import { importLocalArbiterRoot } from '@/arbiter/runtime/arbiter-workspace-client'
import { isArbiterSidebarEnabledForHost } from '@/arbiter/store/use-arbiter-workspace-store'
import { runWithFinally } from '@/lib/run-with-finally'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import type { ParsedExecutionHost } from '../../../../../../shared/execution-host/execution-host'
import { routeAddRepoBrowse } from './add-repo-browse-authority'
import { addRepoBusyLabels } from './add-repo-busy-labels'

function showAddError(error: unknown): void {
  toast.error(extractIpcErrorMessage(error, String(error)))
}

export function useAddRepoArbiterAdmission({
  selectedHost,
  setIsAdding,
  setAddProjectBusyLabel,
  closeModal,
  handleBrowse,
  clearPrefilledServerPath,
  setStep,
  browseWslHost,
  handleAddServerPath
}: {
  selectedHost: ParsedExecutionHost | null
  setIsAdding: (adding: boolean) => void
  setAddProjectBusyLabel: (label: string | null) => void
  closeModal: () => void
  handleBrowse: () => Promise<void>
  clearPrefilledServerPath: () => void
  setStep: (step: 'server-path') => void
  browseWslHost?: (() => void) | null
  handleAddServerPath: (kind: 'git' | 'folder') => Promise<void>
}): {
  onBrowse: () => void
  onAddServerPath: (kind: 'git' | 'folder') => void
} {
  const browseLocal = async (): Promise<void> => {
    if (!(await isArbiterSidebarEnabledForHost('local'))) {
      return handleBrowse()
    }
    setIsAdding(true)
    setAddProjectBusyLabel(addRepoBusyLabels.chooseFolder())
    await runWithFinally(
      async () => {
        if (await importLocalArbiterRoot()) {
          closeModal()
        }
      },
      () => {
        setIsAdding(false)
        setAddProjectBusyLabel(null)
      }
    )
  }

  return {
    onBrowse: () =>
      routeAddRepoBrowse(selectedHost, {
        browseLocal: () => void browseLocal().catch(showAddError),
        browseRuntime: () => {
          clearPrefilledServerPath()
          setStep('server-path')
        },
        browseWslHost
      }),
    onAddServerPath: (kind) => void handleAddServerPath(kind).catch(showAddError)
  }
}
