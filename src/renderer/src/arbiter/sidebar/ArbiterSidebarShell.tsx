import { FolderInput } from 'lucide-react'
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { getWindowSidebarFilters } from '@/components/sidebar/worktree-list/controls/sidebar-filter-actions'
import { useAgentSendTargetWorktreeId } from '@/components/sidebar/worktree-list/listing/use-agent-send-target'
import { useSidebarWorktreeFilters } from '@/components/sidebar/worktree-list/listing/use-filters'
import { useSidebarWorktreeSortOrder } from '@/components/sidebar/worktree-list/listing/use-sort-order'
import { useVisibleSidebarWorktrees } from '@/components/sidebar/worktree-list/listing/use-visible-worktrees'
import { useSidebarCycleOrigin } from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import { useSidebarWorktreeSelection } from '@/components/sidebar/worktree-list/navigation/use-selection'
import { getWorktreeOptionId } from '@/components/sidebar/worktree-list/rows/option-dom'
import { useWorktreeViewportKeyboardNavigation } from '@/components/sidebar/worktree-list/viewport/use-keyboard-navigation'
import type { VirtualizedWorktreeViewportProps } from '@/components/sidebar/worktree-list/viewport/viewport-props'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { findAmbiguousWorktreeIds } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { useCurrentWindowProjectScope } from '@/lib/workspace/ownership/window-ownership-client'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { useAllWorktrees } from '@/store/slices/worktrees/listing/use-worktree-catalog'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getRepoExecutionHostIdOrDefault,
  type ExecutionHostId,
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
import { importArbiterRoot } from '../runtime/arbiter-workspace-client'
import {
  useArbiterCatalogHostId,
  useArbiterProjectSnapshots
} from '../store/use-arbiter-workspace-store'
import { ArbiterAggregateProjectSection } from './ArbiterAggregateProjectSection'
import { ArbiterHostToggle } from './ArbiterSidebarSettingsToggle'

export function ArbiterSidebarShell({
  executionHostId
}: {
  executionHostId: ExecutionHostId
}): React.JSX.Element {
  const t = useTranslate()
  const [importing, setImporting] = useState(false)
  const [collapsed, setCollapsed] = useState(() => new Set<string>())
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
  const { visibleWorktrees } = useVisibleSidebarWorktrees({
    filterState,
    sortBy,
    sortedIds: useSidebarWorktreeSortOrder({ repoMap, sortBy }),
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
    // 隐藏默认分支或休眠工作区时仍保留聚合项目的默认入口。
    const visible = new Set(visibleWorktrees.map(getWorktreeHostIdentity))
    const defaults = allWorktrees.filter(
      (item) =>
        item.isMainWorktree &&
        snapshots.get(getWorktreeExecutionHostId(item, repoOf(item), defaultHostId))?.projects[
          item.repoId
        ] &&
        !visible.has(getWorktreeHostIdentity(item))
    )
    const scoped = scopeWorktreesForProjectWindow({
      scope,
      allWorktrees: [...defaults, ...visibleWorktrees],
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
      if (section.repo.kind !== 'folder') {
        continue
      }
      const rank = ({ worktree }: WorktreeRow): number => {
        const ext = snapshots.get(section.host)?.workspaces[worktree.id]
        if (ext?.isDefault ?? worktree.isMainWorktree) {
          return 0
        }
        return (ext ? ext.kind === 'physical' : worktree.taskFolderRoot) ? 2 : 1
      }
      section.rows.sort((a, b) => rank(a) - rank(b))
    }
    return { sections, rows: sections.flatMap(({ key, rows }) => (collapsed.has(key) ? [] : rows)) }
  }, [
    repos,
    repoMap,
    scope,
    projects,
    defaultHostId,
    visibleWorktrees,
    allWorktrees,
    worktreeLineageById,
    snapshots,
    collapsed
  ])

  const origin = useSidebarCycleOrigin()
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
  const keyboardProps: Pick<
    VirtualizedWorktreeViewportProps,
    | 'rows'
    | 'pinnedDisplayPolicy'
    | 'repoMap'
    | 'activeWorktreeId'
    | 'activeWorkspaceExecutionHostId'
    | 'focusedWorktree'
    | 'focusedWorkspaceExecutionHostId'
    | 'selectedWorktrees'
    | 'onKeyboardSelect'
  > = {
    rows,
    pinnedDisplayPolicy: 'single-location',
    repoMap,
    activeWorktreeId: origin.worktreeId,
    activeWorkspaceExecutionHostId: origin.executionHostId,
    focusedWorktree: selection.focusedWorktree,
    focusedWorkspaceExecutionHostId: selection.focusedWorkspaceExecutionHostId,
    selectedWorktrees: selection.selectedWorktrees.filter((item) => !item.isMainWorktree),
    onKeyboardSelect: selection.selectWorktree
  }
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

  return (
    <div data-worktree-sidebar-container className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-1 px-1 py-1">
        <Button
          variant="ghost"
          size="xs"
          className="min-w-0"
          disabled={importing}
          onClick={() => {
            setImporting(true)
            void importArbiterRoot(executionHostId)
              .catch((error) => toast.error(String(error)))
              .finally(() => setImporting(false))
          }}
        >
          <FolderInput />
          <span className="truncate">
            {t('arbiter.sidebar.importRoot', 'Import multi-repo root')}
          </span>
        </Button>
        <ArbiterHostToggle executionHostId={executionHostId} toolbar />
      </div>
      {importing && (
        <div className="px-2">
          <DelayedLoadingStatus
            label={t('arbiter.sidebar.importing', 'Importing aggregate project')}
          />
        </div>
      )}
      <div
        ref={scrollRef}
        data-worktree-sidebar
        role="listbox"
        aria-label={t('arbiter.sidebar.workspaces', 'Workspaces')}
        aria-activedescendant={activeId}
        tabIndex={0}
        {...containerProps}
        className="worktree-sidebar-scrollbar min-h-0 flex-1 overflow-x-hidden overflow-y-auto pl-1 outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-sidebar-ring"
      >
        {sections.map(({ key, host, repo, rows }) => (
          <ArbiterAggregateProjectSection
            key={key}
            executionHostId={host}
            repo={repo}
            rows={rows}
            collapsed={collapsed.has(key)}
            onToggle={() =>
              setCollapsed((previous) => {
                const next = new Set(previous)
                if (!next.delete(key)) {
                  next.add(key)
                }
                return next
              })
            }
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
