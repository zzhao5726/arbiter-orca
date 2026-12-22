import type { z } from 'zod'
import type { Worktree } from '../worktree/types'
import type { arbiterParamsSchemas } from './rpc-params'
import type {
  ArbiterAggregateProject,
  ArbiterGlobalConfig,
  ArbiterSnapshot,
  ArbiterWorkspaceExt,
  ArbiterWorkspacesChanged,
  BranchPreviewItem,
  ContainerRemovePrecheckResult,
  DiscoveredSourceRepo,
  UnmountPrecheckResult
} from './types'

export type { ArbiterWorkspacesChanged }

export type ArbiterParams = {
  [K in keyof typeof arbiterParamsSchemas]: z.output<(typeof arbiterParamsSchemas)[K]>
}

export function branchConflicts(message: string): Map<string, string> {
  const payload = message.match(/branch_conflict:\s*(\[.*\])/)?.[1]
  if (payload) {
    try {
      const items: Pick<BranchPreviewItem, 'relPath' | 'branch'>[] = JSON.parse(payload)
      return new Map(items.map(({ relPath, branch }) => [relPath, branch]))
    } catch {
      // Preserve the original transport error when its payload is incomplete.
    }
  }
  return new Map()
}

export type PrecheckStale = { error: 'precheck_stale'; precheck: UnmountPrecheckResult }

export type ArbiterResults = {
  getSnapshot: ArbiterSnapshot
  updateGlobalConfig: ArbiterGlobalConfig
  importAggregateRoot: { repoId: string; discoveredCount: number; recoveredContainers: number }
  rescanSourceRepos: { discoveredRepos: DiscoveredSourceRepo[] }
  syncWorktreeContainers: { recoveredCount: number; cleanedEmptyCount: number }
  updateProjectConfig: ArbiterAggregateProject
  createVirtualWorkspace: { worktree: Worktree }
  previewBranchNames: { items: BranchPreviewItem[] }
  createPhysicalWorkspace: { worktree: Worktree; warnings?: string[] }
  attachSubRepos: { worktree: Worktree; attachedPaths: string[] }
  setPrimaryRepo: { workspace: ArbiterWorkspaceExt }
  precheckDetachSubRepo: UnmountPrecheckResult
  detachSubRepo:
    | {
        worktree: Worktree | null
        containerCleaned: boolean
        pendingEmptyCleanup: boolean
        keptBranches: string[]
      }
    | PrecheckStale
  precheckRemoveContainer: ContainerRemovePrecheckResult
  removePhysicalContainer: { removed: boolean; keptBranches: string[] } | PrecheckStale
}

export type ArbiterWorkspaceApi = {
  [K in keyof ArbiterParams]: (params: ArbiterParams[K]) => Promise<ArbiterResults[K]>
} & {
  onChanged: (callback: (payload: ArbiterWorkspacesChanged) => void) => () => void
}
