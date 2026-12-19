import { buildManualOrderUpdatesForVisibleGroups } from '@/components/sidebar/worktree-list/drag/worktree-manual-order'
import type { WorktreeMetaBatchUpdate } from '@/store/slices/worktrees/metadata/worktree-meta-update-options'
import type { ArbiterSnapshot, ExecutionHostId } from '../../../../shared/arbiter/types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeRow } from '../../../../shared/sidebar-list/row-types'
import type { WorkspaceSortBy } from '../../../../shared/workspace-view/workspace-row-sort'
import type { Worktree } from '../../../../shared/worktree/types'

export const ARBITER_WORKSPACE_DRAG_TYPE = 'application/x-arbiter-workspace-key'
export const ARBITER_COLLAPSED_PROJECTS_KEY = 'orca.arbiter.sidebar.collapsedProjects'
export const ARBITER_EXPANDED_GROUPS_KEY = 'orca.arbiter.sidebar.expandedGroups'

export type ArbiterWorkspaceDragGroup = 'physical' | 'virtual'

export function arbiterGroupKey(sectionKey: string, group: ArbiterWorkspaceDragGroup): string {
  return `${sectionKey}:${group}`
}

export function readStoredKeySet(storageKey: string): Set<string> {
  try {
    const raw = window.localStorage.getItem(storageKey)
    if (!raw) {
      return new Set()
    }
    const parsed: unknown = JSON.parse(raw)
    return new Set(
      Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
    )
  } catch {
    return new Set()
  }
}

export function writeStoredKeySet(storageKey: string, value: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify([...value]))
  } catch {
    // 忽略浏览器存储配额或禁用异常，保留内存态折叠状态。
  }
}

export function toggleStoredKey(
  storageKey: string,
  current: ReadonlySet<string>,
  key: string
): Set<string> {
  const next = new Set(current)
  if (!next.delete(key)) {
    next.add(key)
  }
  writeStoredKeySet(storageKey, next)
  return next
}

export type ArbiterWorkspaceSection = {
  key: string
  host: ExecutionHostId
  repo: Repo
  rows: WorktreeRow[]
}

export function isPhysicalArbiterWorkspaceRow(
  repo: Repo,
  worktree: Worktree,
  snapshot?: ArbiterSnapshot | null
): boolean {
  if (repo.kind !== 'folder' || !snapshot?.projects[repo.id]) {
    return false
  }
  const workspace = snapshot.workspaces[worktree.id]
  return workspace ? workspace.kind === 'physical' : Boolean(worktree.taskFolderRoot)
}

export function getArbiterWorkspaceDragGroup(
  repo: Repo,
  worktree: Worktree,
  snapshot?: ArbiterSnapshot | null
): ArbiterWorkspaceDragGroup | null {
  if (!(repo.kind === 'folder' && snapshot?.projects[repo.id]) && worktree.isMainWorktree) {
    return null
  }
  return isPhysicalArbiterWorkspaceRow(repo, worktree, snapshot) ? 'physical' : 'virtual'
}

export function sortArbiterSectionRows(
  section: ArbiterWorkspaceSection,
  snapshot?: ArbiterSnapshot | null
): void {
  if (section.repo.kind !== 'folder') {
    return
  }
  const rank = ({ worktree }: WorktreeRow): number =>
    isPhysicalArbiterWorkspaceRow(section.repo, worktree, snapshot) ? 1 : 0
  section.rows.sort((a, b) => rank(a) - rank(b))
}

export function visibleArbiterSectionRows(
  sections: readonly ArbiterWorkspaceSection[],
  snapshots: ReadonlyMap<ExecutionHostId, ArbiterSnapshot | null>,
  collapsedProjects: ReadonlySet<string>,
  expandedGroups: ReadonlySet<string>
): WorktreeRow[] {
  return sections.flatMap((section) => {
    if (collapsedProjects.has(section.key)) {
      return []
    }
    const snapshot = snapshots.get(section.host)
    if (section.repo.kind !== 'folder' || !snapshot?.projects[section.repo.id]) {
      return section.rows
    }
    const virtualExpanded = expandedGroups.has(arbiterGroupKey(section.key, 'virtual'))
    const physicalExpanded = expandedGroups.has(arbiterGroupKey(section.key, 'physical'))
    return section.rows.filter((row) =>
      isPhysicalArbiterWorkspaceRow(section.repo, row.worktree, snapshot)
        ? physicalExpanded
        : virtualExpanded
    )
  })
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

  const targetSnapshot = snapshots.get(targetSection.host)
  const sourceRow = targetSection.rows.find((row) => row.rowKey === sourceRowKey)
  const targetRow = targetSection.rows.find((row) => row.rowKey === targetRowKey)
  if (!sourceRow || !targetRow) {
    return null
  }
  const sourceGroup = getArbiterWorkspaceDragGroup(
    targetSection.repo,
    sourceRow.worktree,
    targetSnapshot
  )
  const targetGroup = getArbiterWorkspaceDragGroup(
    targetSection.repo,
    targetRow.worktree,
    targetSnapshot
  )
  if (!sourceGroup || sourceGroup !== targetGroup) {
    return null
  }

  const groupKeyOf = (sectionKey: string, group: ArbiterWorkspaceDragGroup): string =>
    `${sectionKey}\0${group}`
  const rowsInGroup = (
    section: ArbiterWorkspaceSection,
    group: ArbiterWorkspaceDragGroup
  ): WorktreeRow[] =>
    section.rows.filter(
      (row) =>
        getArbiterWorkspaceDragGroup(section.repo, row.worktree, snapshots.get(section.host)) ===
        group
    )

  const reorderableRows = rowsInGroup(targetSection, sourceGroup)
  if (reorderableRows.length < 2) {
    return null
  }
  const targetIndex = reorderableRows.findIndex((row) => row.rowKey === targetRowKey)
  if (targetIndex === -1) {
    return null
  }
  const dropIndex = position === 'after' ? targetIndex + 1 : targetIndex

  const groups: { key: string; worktreeIds: string[] }[] = []
  const rowOwnerByKey = new Map<string, { host: ExecutionHostId; worktreeId: string }>()
  if (sortBy === 'manual') {
    groups.push({
      key: groupKeyOf(sourceSectionKey, sourceGroup),
      worktreeIds: reorderableRows.map((row) => row.rowKey)
    })
    for (const row of reorderableRows) {
      rowOwnerByKey.set(row.rowKey, { host: targetSection.host, worktreeId: row.worktree.id })
    }
  } else {
    for (const section of sections) {
      for (const group of ['physical', 'virtual'] as const) {
        const groupedRows = rowsInGroup(section, group)
        if (!groupedRows.length) {
          continue
        }
        groups.push({
          key: groupKeyOf(section.key, group),
          worktreeIds: groupedRows.map((row) => row.rowKey)
        })
        for (const row of groupedRows) {
          rowOwnerByKey.set(row.rowKey, { host: section.host, worktreeId: row.worktree.id })
        }
      }
    }
  }
  const allWorktreeIds = groups.flatMap((group) => group.worktreeIds)
  const rankByWorktreeId =
    sortBy === 'manual' ? readStrictMonotonicRanks(reorderableRows) : undefined

  const result = buildManualOrderUpdatesForVisibleGroups({
    groups,
    sourceGroupKey: groupKeyOf(sourceSectionKey, sourceGroup),
    draggedIds: [sourceRowKey],
    dropIndex,
    now,
    rankByWorktreeId,
    allWorktreeIds
  })
  if (!result.changed || result.updates.size === 0) {
    return null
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
