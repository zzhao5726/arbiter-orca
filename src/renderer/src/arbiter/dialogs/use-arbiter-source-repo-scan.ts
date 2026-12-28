import { useEffect, useState } from 'react'
import type { ArbiterAggregateProject, ExecutionHostId } from '#shared/arbiter/types'
import { arbiterWorkspaceClient } from '../runtime/arbiter-workspace-client'
import {
  applyArbiterProjectSnapshot,
  getArbiterSnapshot
} from '../store/use-arbiter-workspace-store'

export function useArbiterSourceRepoScan(
  executionHostId: ExecutionHostId,
  { repoId, rootPath }: Pick<ArbiterAggregateProject, 'repoId' | 'rootPath'>
): { scanning: boolean; scanError: string | null } {
  const [scanning, setScanning] = useState(true)
  const [scanError, setScanError] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setScanning(true)
    setScanError(null)
    void arbiterWorkspaceClient
      .rescanSourceRepos({ executionHostId, repoId })
      .then(
        ({ discoveredRepos }) => {
          if (!active) {
            return
          }
          const latest = getArbiterSnapshot(executionHostId)?.projects[repoId]
          if (latest?.rootPath === rootPath) {
            applyArbiterProjectSnapshot(executionHostId, { ...latest, discoveredRepos })
          }
        },
        (cause: unknown) => {
          if (active) {
            setScanError(String(cause))
          }
        }
      )
      .finally(() => {
        if (active) {
          setScanning(false)
        }
      })
    return () => {
      active = false
    }
  }, [executionHostId, repoId, rootPath])

  return { scanning, scanError }
}
