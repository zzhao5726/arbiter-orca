import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { getWindowSidebarFilters } from '@/lib/workspace/sidebar-visibility/sidebar-filter-actions'
import { useAgentSendTargetWorktreeId } from '@/components/sidebar/worktree-list/listing/use-agent-send-target'
import { useSidebarWorktreeFilters } from '@/components/sidebar/worktree-list/listing/use-filters'
import { switchSortToManualAfterDrop } from '@/components/sidebar/worktree-list/listing/manual-sort-switch-toast'
import { useSidebarWorktreeSortOrder } from '@/components/sidebar/worktree-list/listing/use-sort-order'
import { useVisibleSidebarWorktrees } from '@/components/sidebar/worktree-list/listing/use-visible-worktrees'
import { useSidebarCycleOrigin } from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import { useSidebarWorktreeSelection } from '@/components/sidebar/worktree-list/navigation/use-selection'
import { getWorktreeOptionId } from '@/components/sidebar/worktree-list/rows/option-dom'
import { useWorktreeViewportKeyboardNavigation } from '@/components/sidebar/worktree-list/viewport/use-keyboard-navigation'
import type { VirtualizedWorktreeViewportProps } from '@/components/sidebar/worktree-list/viewport/viewport-props'
import { Button } from '@/components/ui/button'
import { findAmbiguousWorktreeIds } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { useCurrentWindowProjectScope } from '@/lib/workspace/ownership/window-ownership-client'
import { appStoreActions } from '@/store/actions'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getRepoExecutionHostIdOrDefault,
  getWorktreeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { isRepoHiddenFromProjects } from '../../../../shared/project/catalog/hidden-projects'
import { createHostScopedRepoOf } from '../../../../shared/sidebar-list/feed/sidebar-feed-index'
import { getVisibleSidebarHostIdSet } from '../../../../shared/sidebar-list/hosts/host-filtering'
import {
  filterReposForProjectWindow,
  scopeWorktreesForProjectWindow
} from '../../../../shared/sidebar-list/project-window-scope'
import type { WorktreeRow } from '../../../../shared/sidebar-list/row-types'
import { isActiveSidebarWorkspace } from '../../../../shared/sidebar-list/selection/active-workspace'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import {
  useArbiterCatalogHostId,
  useArbiterProjectSnapshots
} from '../store/use-arbiter-workspace-store'
import {
  ARBITER_COLLAPSED_PROJECTS_KEY,
  ARBITER_EXPANDED_GROUPS_KEY,
  arbiterGroupKey,
  buildArbiterWorkspaceReorderUpdates,
  readStoredKeySet,
  sortArbiterSectionRows,
  toggleStoredKey,
  visibleArbiterSectionRows,
  type ArbiterWorkspaceDragGroup
} from './arbiter-workspace-drag'
import { ArbiterSidebarEmptyState } from './ArbiterSidebarEmptyState'
import { ArbiterAggregateProjectSection } from './ArbiterAggregateProjectSection'

const EMPTY_WORKSPACE_STATUSES = [] as const

export function ArbiterSidebarShell(): React.JSX.Element {
  const t = useTranslate()
  const [collapsed, setCollapsed] = useState(() => readStoredKeySet(ARBITER_COLLAPSED_PROJECTS_KEY))
  const [expandedGroups, setExpandedGroups] = useState(() =>
    readStoredKeySet(ARBITER_EXPANDED_GROUPS_KEY)
  )
  const toggleGroup = (key: string, group: ArbiterWorkspaceDragGroup): void =>
    setExpandedGroups(
      toggleStoredKey(ARBITER_EXPANDED_GROUPS_KEY, expandedGroups, arbiterGroupKey(key, group))
    )
  const [draggedKey, setDraggedKey] = useState<string | null>(null)
  const [dropIndicator, setDropIndicator] = useState<{
    key: string
    position: 'before' | 'after'
  } | null>(null)
  const [draggedWorkspace, setDraggedWorkspace] = useState<{
    sectionKey: string
    rowKey: string
    group: ArbiterWorkspaceDragGroup
  } | null>(null)
  const [workspaceDropIndicator, setWorkspaceDropIndicator] = useState<{
    sectionKey: string
    rowKey: string
    position: 'before' | 'after'
  } | null>(null)
  const repos = useAppStoreKey('repos')
  const repoMap = useRepoMap()
  const allWorktrees = useAllWorktrees()
  const ambiguousIds = useMemo(() => findAmbiguousWorktreeIds(allWorktrees), [allWorktrees])
  const defaultHostId = useArbiterCatalogHostId()
  const sortBy = useAppStoreKey('sortBy')
  const worktreeLineageById = useAppStoreKey('worktreeLineageById')
  const scope = useCurrentWindowProjectScope()
  const { filterState: filters, hasFilters, clearFilters } = useSidebarWorktreeFilters()
  const filterState = useMemo(() => getWindowSidebarFilters(filters, scope), [filters, scope])
  const { sortedIds } = useSidebarWorktreeSortOrder({
    repoMap,
    sortBy,
    groupBy: 'repo',
    workspaceStatuses: EMPTY_WORKSPACE_STATUSES
  })
  const { visibleWorktrees } = useVisibleSidebarWorktrees({
    filterState,
    sortBy,
    sortedIds,
    repoMap,
    worktreeLineageById,
    defaultHostId,
    agentSendTargetWorktreeId: useAgentSendTargetWorktreeId()
  })

  const projects = useMemo(() => {
    const hosts = getVisibleSidebarHostIdSet(
      filterState.visibleWorkspaceHostIds,
      filterState.workspaceHostScope
    )
    const scopedRepos = scope ? filterReposForProjectWindow(repos, scope) : repos
    return scopedRepos.flatMap((repo) => {
      const host = getRepoExecutionHostIdOrDefault(repo, defaultHostId)
      if (
        isRepoHiddenFromProjects(repo) ||
        (hosts && !hosts.has(host)) ||
        (filterState.filterRepoIds.length && !filterState.filterRepoIds.includes(repo.id))
      ) {
        return []
      }
      const key = JSON.stringify([host, repo.id])
      return [{ key, repo, host }]
    })
  }, [repos, scope, filterState, defaultHostId])
  const projectHosts = useMemo(
    () => [
      ...new Set(projects.filter(({ repo }) => repo.kind === 'folder').map(({ host }) => host))
    ],
    [projects]
  )
  const snapshots = useArbiterProjectSnapshots(projectHosts)
  const { sections, rows } = useMemo(() => {
    const repoOf = createHostScopedRepoOf(repos, repoMap)
    const sections = projects.map((project) => ({ ...project, rows: new Array<WorktreeRow>() }))
    const byKey = new Map(sections.map((section) => [section.key, section]))
    const scoped = scopeWorktreesForProjectWindow({
      scope,
      allWorktrees: visibleWorktrees,
      repoOf,
      defaultHostId,
      worktreeLineageById
    })
    for (const item of scoped.scopedWorktrees) {
      const host = getWorktreeExecutionHostId(item, repoOf(item), defaultHostId)
      const section = byKey.get(JSON.stringify([host, item.repoId]))
      if (!section) {
        continue
      }
      const worktree = item.hostId ? item : { ...item, hostId: host }
      section.rows.push({
        type: 'item',
        rowKey: getWorktreeHostIdentity(worktree),
        sectionKey: section.key,
        repo: section.repo,
        worktree,
        depth: 0,
        groupDepth: 0,
        isLastLineageChild: false,
        lineageChildCount: 0
      })
    }
    for (const section of sections) {
      sortArbiterSectionRows(section, snapshots.get(section.host))
    }
    return {
      sections,
      rows: visibleArbiterSectionRows(sections, snapshots, collapsed, expandedGroups)
    }
  }, [
    repos,
    repoMap,
    scope,
    projects,
    defaultHostId,
    visibleWorktrees,
    worktreeLineageById,
    snapshots,
    collapsed,
    expandedGroups
  ])

  const origin = useSidebarCycleOrigin()
  const canReorder = !scope && sections.length > 1
  const clearProjectDrag = useCallback(() => {
    setDraggedKey(null)
    setDropIndicator(null)
  }, [])
  const clearWorkspaceDrag = useCallback(() => {
    setDraggedWorkspace(null)
    setWorkspaceDropIndicator(null)
  }, [])
  const clearWorkspaceDropIndicator = useCallback(() => {
    setWorkspaceDropIndicator(null)
  }, [])
  const commitWorkspaceReorder = useCallback(
    (
      sourceSectionKey: string,
      sourceRowKey: string,
      targetRowKey: string,
      position: 'before' | 'after'
    ): void => {
      const updates = buildArbiterWorkspaceReorderUpdates({
        sections,
        snapshots,
        sortBy,
        sourceSectionKey,
        sourceRowKey,
        targetRowKey,
        position,
        now: Date.now()
      })
      if (!updates) {
        return
      }
      switchSortToManualAfterDrop()
      void appStoreActions.updateWorktreesMeta(updates)
    },
    [sections, snapshots, sortBy]
  )
  const commitProjectReorder = useCallback(
    (sourceKey: string, targetKey: string, position: 'before' | 'after'): void => {
      if (sourceKey === targetKey) {
        return
      }
      const keyOf = (item: (typeof repos)[number]): string =>
        JSON.stringify([getRepoExecutionHostIdOrDefault(item, defaultHostId), item.id])
      const fromIndex = repos.findIndex((item) => keyOf(item) === sourceKey)
      const targetIndex = repos.findIndex((item) => keyOf(item) === targetKey)
      if (fromIndex === -1 || targetIndex === -1) {
        return
      }
      const nextRepos = [...repos]
      const [moved] = nextRepos.splice(fromIndex, 1)
      if (!moved) {
        return
      }
      let insertIndex = fromIndex < targetIndex ? targetIndex - 1 : targetIndex
      if (position === 'after') {
        insertIndex += 1
      }
      if (insertIndex === fromIndex) {
        return
      }
      nextRepos.splice(insertIndex, 0, moved)
      void appStoreActions.reorderRepos(nextRepos.map((item) => item.id))
    },
    [repos, defaultHostId]
  )
  const selection = useSidebarWorktreeSelection({
    sectionRows: rows,
    pinnedDisplayPolicy: 'single-location',
    active: { worktreeId: origin.worktreeId, hostId: origin.executionHostId }
  })
  const scrollRef = useRef<HTMLDivElement>(null)
  const reveal = useRef(false)
  const markDirectScrollInput = useCallback(() => {
    reveal.current = true
  }, [])
  const keyboardProps = {
    rows,
    pinnedDisplayPolicy: 'single-location',
    repoMap,
    activeWorktreeId: origin.worktreeId,
    activeWorkspaceExecutionHostId: origin.executionHostId,
    focusedWorktree: selection.focusedWorktree,
    focusedWorkspaceExecutionHostId: selection.focusedWorkspaceExecutionHostId,
    selectedWorktrees: selection.selectedWorktrees.filter((item) => !item.isMainWorktree),
    onKeyboardSelect: selection.selectWorktree
  } satisfies Partial<VirtualizedWorktreeViewportProps>
  const { containerProps, keyboardPreview } = useWorktreeViewportKeyboardNavigation({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook and neighbor prewarm only read the navigation fields above.
    props: keyboardProps as VirtualizedWorktreeViewportProps,
    scrollRef,
    markDirectScrollInput
  })
  const active = keyboardPreview ?? origin
  const activeKey = rows.find(({ worktree }) =>
    isActiveSidebarWorkspace(worktree, {
      worktreeId: active.worktreeId,
      hostId: active.executionHostId
    })
  )?.rowKey
  const activeId = activeKey && getWorktreeOptionId(activeKey)
  useLayoutEffect(() => {
    if (activeId && reveal.current) {
      document.getElementById(activeId)?.scrollIntoView({ block: 'nearest' })
      reveal.current = false
    }
  }, [activeId])

  if (!sections.length) {
    return (
      <ArbiterSidebarEmptyState
        hasFilters={hasFilters}
        onClearFilters={clearFilters}
        projectWindowScope={scope}
      />
    )
  }

  return (
    <div data-worktree-sidebar-container className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        data-worktree-sidebar
        role="listbox"
        aria-label={t('arbiter.sidebar.workspaces', 'Workspaces')}
        aria-activedescendant={activeId}
        tabIndex={0}
        onDragLeave={(event) => {
          if (
            (draggedKey || draggedWorkspace) &&
            !(
              event.relatedTarget instanceof Node &&
              event.currentTarget.contains(event.relatedTarget)
            )
          ) {
            setDropIndicator(null)
            setWorkspaceDropIndicator(null)
          }
        }}
        {...containerProps}
        className="worktree-sidebar-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-1.5 py-1 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-ring"
      >
        {sections.map(({ key, host, repo, rows }) => (
          <ArbiterAggregateProjectSection
            key={key}
            sectionKey={key}
            executionHostId={host}
            repo={repo}
            rows={rows}
            collapsed={collapsed.has(key)}
            virtualGroupExpanded={expandedGroups.has(arbiterGroupKey(key, 'virtual'))}
            physicalGroupExpanded={expandedGroups.has(arbiterGroupKey(key, 'physical'))}
            canReorder={canReorder}
            isDragging={draggedKey === key}
            dropPosition={dropIndicator?.key === key ? dropIndicator.position : null}
            onDragStartProject={setDraggedKey}
            onDragOverProject={(targetKey, position) =>
              setDropIndicator((prev) =>
                prev?.key === targetKey && prev.position === position
                  ? prev
                  : { key: targetKey, position }
              )
            }
            onDropProject={(targetKey, position) => {
              if (draggedKey) {
                commitProjectReorder(draggedKey, targetKey, position)
              }
              clearProjectDrag()
            }}
            onDragEndProject={clearProjectDrag}
            draggedWorkspaceRowKey={
              draggedWorkspace?.sectionKey === key ? draggedWorkspace.rowKey : null
            }
            draggedWorkspaceGroup={
              draggedWorkspace?.sectionKey === key ? draggedWorkspace.group : null
            }
            workspaceDropIndicator={
              workspaceDropIndicator?.sectionKey === key
                ? {
                    rowKey: workspaceDropIndicator.rowKey,
                    position: workspaceDropIndicator.position
                  }
                : null
            }
            onDragStartWorkspace={(rowKey, group) =>
              setDraggedWorkspace({ sectionKey: key, rowKey, group })
            }
            onDragOverWorkspace={(rowKey, position) =>
              setWorkspaceDropIndicator((prev) =>
                prev?.sectionKey === key && prev.rowKey === rowKey && prev.position === position
                  ? prev
                  : { sectionKey: key, rowKey, position }
              )
            }
            onDropWorkspace={(rowKey, position) => {
              if (draggedWorkspace?.sectionKey === key) {
                commitWorkspaceReorder(key, draggedWorkspace.rowKey, rowKey, position)
              }
              clearWorkspaceDrag()
            }}
            onDragEndWorkspace={clearWorkspaceDrag}
            onClearWorkspaceDropIndicator={clearWorkspaceDropIndicator}
            onToggle={() =>
              setCollapsed(toggleStoredKey(ARBITER_COLLAPSED_PROJECTS_KEY, collapsed, key))
            }
            onToggleVirtualGroup={() => toggleGroup(key, 'virtual')}
            onTogglePhysicalGroup={() => toggleGroup(key, 'physical')}
            activeKey={activeKey}
            ambiguousIds={ambiguousIds}
            onSelect={selection.selectWorktree}
          />
        ))}
        {!rows.length && hasFilters && (
          <Button size="xs" variant="ghost-inset" onClick={clearFilters}>
            {t('arbiter.sidebar.clearFilters', 'Clear filters')}
          </Button>
        )}
      </div>
    </div>
  )
}
