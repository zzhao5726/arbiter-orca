import { useEffect, useMemo, useState } from 'react'
import type { ArbiterParams } from '../../../../shared/arbiter/ipc-contract'
import type {
  ArbiterAggregateProject,
  BranchPreviewItem,
  DiscoveredSourceRepo,
  ExecutionHostId,
  WorkspaceBranchNamingOverride
} from '../../../../shared/arbiter/types'
import { translate } from '@/i18n/i18n'
import { arbiterWorkspaceClient as client } from '../runtime/arbiter-workspace-client'

type Preview = {
  request: ArbiterParams['previewBranchNames']
  items: BranchPreviewItem[]
  error?: string
}

export function selectedOverrides(
  items: BranchPreviewItem[],
  values: Record<string, string>
): Record<string, string> {
  return Object.fromEntries(
    items.flatMap(({ relPath }) =>
      Object.hasOwn(values, relPath) && values[relPath].trim()
        ? [[relPath, values[relPath].trim()]]
        : []
    )
  )
}

export function useArbiterBranchPreview(
  executionHostId: ExecutionHostId,
  project: ArbiterAggregateProject,
  containerName: string,
  changeSlug: string | undefined,
  changeId: string | undefined,
  selected: DiscoveredSourceRepo[],
  includeSpecHub: boolean,
  branchNaming?: WorkspaceBranchNamingOverride
) {
  const [preview, setPreview] = useState<Preview>()
  const codeRepoTemplate = branchNaming?.codeRepoTemplate?.trim() || undefined
  const specHubTemplate = branchNaming?.specHubTemplate?.trim() || undefined
  // The host resolves templates, bases and sources from the project snapshot, outside the IPC payload.
  const request = useMemo(
    () => ({
      executionHostId,
      repoId: project.repoId,
      containerName,
      changeSlug,
      changeId,
      ...(codeRepoTemplate || specHubTemplate
        ? {
            branchNaming: {
              ...(codeRepoTemplate ? { codeRepoTemplate } : {}),
              ...(specHubTemplate ? { specHubTemplate } : {})
            }
          }
        : {}),
      selectedRelPaths: selected.map((repo) => repo.relPath),
      includeSpecHub
    }),
    [
      executionHostId,
      project,
      containerName,
      changeSlug,
      changeId,
      codeRepoTemplate,
      specHubTemplate,
      selected,
      includeSpecHub
    ]
  )
  const count = selected.length + Number(includeSpecHub)
  const shouldPreview = count > 0 && !!containerName.trim()
  const current = shouldPreview && preview?.request === request ? preview : undefined

  useEffect(() => {
    if (!shouldPreview) {
      return
    }
    let active = true
    const timer = setTimeout(() => {
      void client.previewBranchNames(request).then(
        ({ items }) => {
          if (!active) {
            return
          }
          const paths = new Set(items.filter((item) => !item.isSpecHub).map((item) => item.relPath))
          const complete =
            items.length === count &&
            items.some((item) => item.isSpecHub) === includeSpecHub &&
            request.selectedRelPaths.every((path) => paths.has(path))
          setPreview(
            complete
              ? { request, items }
              : {
                  request,
                  items: [],
                  error: translate('arbiter.picker.retry', 'Repo selection changed. Preview again.')
                }
          )
        },
        (reason: unknown) => {
          if (active) {
            setPreview({ request, items: [], error: String(reason) })
          }
        }
      )
    }, 180)
    return () => {
      active = false
      clearTimeout(timer)
    }
  }, [request, shouldPreview, count, includeSpecHub])

  return {
    current,
    count,
    pending: shouldPreview && !current,
    selectedRelPaths: request.selectedRelPaths
  }
}
