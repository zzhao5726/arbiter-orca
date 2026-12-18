import { buildManualOrderUpdatesForVisibleGroups } from '@/components/sidebar/worktree-list/drag/worktree-manual-order'
import type { WorktreeMetaBatchUpdate } from '@/store/slices/worktrees/metadata/worktree-meta-update-options'
import type { ArbiterSnapshot, ExecutionHostId } from '../../../../shared/arbiter/types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeRow } from '../../../../shared/sidebar-list/row-types'
import type { WorkspaceSortBy } from '../../../../shared/workspace-view/workspace-row-sort'
import type { Worktree } from '../../../../shared/worktree/types'

export const ARBITER_WORKSPACE_DRAG_TYPE = 'application/x-arbiter-workspace-key'

export type ArbiterWorkspaceSection = {
  key: string
  host: ExecutionHostId
  repo: Repo
  rows: WorktreeRow[]
}

export function isDefaultArbiterWorkspaceRow(
  repo: Repo,
  worktree: Worktree,
  snapshot?: ArbiterSnapshot | null
): boolean {
  const project = repo.kind === 'folder' ? snapshot?.projects[repo.id] : undefined
  const workspace = project ? snapshot?.workspaces[worktree.id] : undefined
  return (
    workspace?.isDefault ??
    (repo.kind === 'folder' && worktree.isMainWorktree && (!snapshot || !!project))
  )
}

function readStrictMonotonicRanks(rows: readonly WorktreeRow[]): Map<string, number> | undefined {
  const rankByWorktreeId = new Map<string, number>()
  let previousRank = Number.POSITIVE_INFINITY
  for (const row of rows) {
    const rank = row.worktree.manualOrder
    if (typeof rank !== 'number' || !Number.isFinite(rank) || rank >= previousRank) {
      return undefined
    }
    rankByWorktreeId.set(row.rowKey, rank)
    previousRank = rank
  }
  return rankByWorktreeId
}

export function buildArbiterWorkspaceReorderUpdates(args: {
  sections: readonly ArbiterWorkspaceSection[]
  snapshots: ReadonlyMap<ExecutionHostId, ArbiterSnapshot | null>
  sortBy: WorkspaceSortBy
  sourceSectionKey: string
  sourceRowKey: string
  targetRowKey: string
  position: 'before' | 'after'
  now: number
}): WorktreeMetaBatchUpdate[] | null {
  const {
    sections,
    snapshots,
    sortBy,
    sourceSectionKey,
    sourceRowKey,
    targetRowKey,
    position,
    now
  } = args
  if (sourceRowKey === targetRowKey) {
    return null
  }
  const targetSection = sections.find((section) => section.key === sourceSectionKey)
  if (!targetSection) {
    return null
  }

  const reorderableOf = (section: ArbiterWorkspaceSection): WorktreeRow[] =>
    section.rows.filter(
      (row) =>
        !isDefaultArbiterWorkspaceRow(section.repo, row.worktree, snapshots.get(section.host))
    )

  const reorderableRows = reorderableOf(targetSection)
  if (reorderableRows.length < 2 || !reorderableRows.some((row) => row.rowKey === sourceRowKey)) {
    return null
  }

  const targetRow = targetSection.rows.find((row) => row.rowKey === targetRowKey)
  if (!targetRow) {
    return null
  }
  const targetIsDefault = isDefaultArbiterWorkspaceRow(
    targetSection.repo,
    targetRow.worktree,
    snapshots.get(targetSection.host)
  )
  let dropIndex = 0
  if (!targetIsDefault) {
    const targetIndex = reorderableRows.findIndex((row) => row.rowKey === targetRowKey)
    if (targetIndex === -1) {
      return null
    }
    dropIndex = position === 'after' ? targetIndex + 1 : targetIndex
  }

  const sectionsForWrite = sortBy === 'manual' ? [targetSection] : sections
  const groups = sectionsForWrite.map((section) => ({
    key: section.key,
    worktreeIds: reorderableOf(section).map((row) => row.rowKey)
  }))
  const allWorktreeIds = groups.flatMap((group) => group.worktreeIds)
  const rankByWorktreeId =
    sortBy === 'manual' ? readStrictMonotonicRanks(reorderableRows) : undefined

  const result = buildManualOrderUpdatesForVisibleGroups({
    groups,
    sourceGroupKey: sourceSectionKey,
    draggedIds: [sourceRowKey],
    dropIndex,
    now,
    rankByWorktreeId,
    allWorktreeIds
  })
  if (!result.changed || result.updates.size === 0) {
    return null
  }

  const rowOwnerByKey = new Map<string, { host: ExecutionHostId; worktreeId: string }>()
  for (const section of sectionsForWrite) {
    for (const row of reorderableOf(section)) {
      rowOwnerByKey.set(row.rowKey, { host: section.host, worktreeId: row.worktree.id })
    }
  }

  const updates: WorktreeMetaBatchUpdate[] = []
  for (const [rowKey, metaUpdates] of result.updates) {
    const owner = rowOwnerByKey.get(rowKey)
    if (owner) {
      updates.push({
        worktreeId: owner.worktreeId,
        executionHostId: owner.host,
        updates: metaUpdates
      })
    }
  }
  return updates.length > 0 ? updates : null
}
