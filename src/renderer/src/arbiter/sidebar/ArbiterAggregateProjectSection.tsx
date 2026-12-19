import {
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Layers,
  Plus,
  RefreshCw,
  Settings
} from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { openHeaderCreateComposer } from '@/components/sidebar/worktree-list/rows/header-create-workspace-target'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import type { ArbiterAggregateProject, ExecutionHostId } from '../../../../shared/arbiter/types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeRow } from '../../../../shared/sidebar-list/row-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { ArbiterProjectSettingsDialog } from '../dialogs/ArbiterProjectSettingsDialog'
import { ArbiterRepoPickerDialog } from '../dialogs/ArbiterRepoPickerDialog'
import { ArbiterVirtualWorkspaceDialog } from '../dialogs/ArbiterVirtualWorkspaceDialog'
import {
  arbiterWorkspaceClient,
  emitArbiterWorkspacesChanged
} from '../runtime/arbiter-workspace-client'
import { getArbiterSnapshot, useArbiterWorkspaceStore } from '../store/use-arbiter-workspace-store'
import {
  isPhysicalArbiterWorkspaceRow,
  type ArbiterWorkspaceDragGroup
} from './arbiter-workspace-drag'
import { ArbiterProjectHeaderRow, type ArbiterProjectHeaderAction } from './ArbiterProjectHeaderRow'
import { ArbiterWorkspaceRowItem } from './ArbiterWorkspaceRowItem'

type Props = {
  sectionKey: string
  executionHostId: ExecutionHostId
  repo: Repo
  rows: WorktreeRow[]
  collapsed: boolean
  virtualGroupExpanded: boolean
  physicalGroupExpanded: boolean
  canReorder: boolean
  isDragging: boolean
  dropPosition: 'before' | 'after' | null
  onDragStartProject: (key: string) => void
  onDragOverProject: (key: string, position: 'before' | 'after') => void
  onDropProject: (key: string, position: 'before' | 'after') => void
  onDragEndProject: () => void
  draggedWorkspaceRowKey: string | null
  draggedWorkspaceGroup: ArbiterWorkspaceDragGroup | null
  workspaceDropIndicator: { rowKey: string; position: 'before' | 'after' } | null
  onDragStartWorkspace: (rowKey: string, group: ArbiterWorkspaceDragGroup) => void
  onDragOverWorkspace: (rowKey: string, position: 'before' | 'after') => void
  onDropWorkspace: (rowKey: string, position: 'before' | 'after') => void
  onDragEndWorkspace: () => void
  onClearWorkspaceDropIndicator: () => void
  onToggle: () => void
  onToggleVirtualGroup: () => void
  onTogglePhysicalGroup: () => void
  activeKey?: string
  onSelect: (worktree: Worktree) => void
  ambiguousIds: ReadonlySet<string>
}

async function runProjectAction(
  setBusy: (busy: boolean) => void,
  action: () => Promise<void>
): Promise<void> {
  setBusy(true)
  try {
    await action()
  } catch (cause) {
    toast.error(String(cause))
  } finally {
    setBusy(false)
  }
}

export function ArbiterAggregateProjectSection({
  sectionKey,
  executionHostId,
  repo,
  rows,
  collapsed,
  virtualGroupExpanded,
  physicalGroupExpanded,
  canReorder,
  isDragging,
  dropPosition,
  onDragStartProject,
  onDragOverProject,
  onDropProject,
  onDragEndProject,
  draggedWorkspaceRowKey,
  draggedWorkspaceGroup,
  workspaceDropIndicator,
  onDragStartWorkspace,
  onDragOverWorkspace,
  onDropWorkspace,
  onDragEndWorkspace,
  onClearWorkspaceDropIndicator,
  onToggle,
  onToggleVirtualGroup,
  onTogglePhysicalGroup,
  activeKey,
  onSelect,
  ambiguousIds
}: Props): React.JSX.Element {
  const t = useTranslate()
  const snapshot = useArbiterWorkspaceStore(repo.kind === 'folder' ? executionHostId : null)
  const storedProject = snapshot?.projects[repo.id]
  const [scan, setScan] = useState<{
    previous: ArbiterAggregateProject
    current: ArbiterAggregateProject
  } | null>(null)
  const project = scan && scan.previous === storedProject ? scan.current : storedProject
  const [refreshing, setRefreshing] = useState(false)
  const [collapsedRows, setCollapsedRows] = useState(() => new Set<string>())
  const toggleRowCollapse = (rowKey: string): void => {
    setCollapsedRows((previous) => {
      const next = new Set(previous)
      if (!next.delete(rowKey)) {
        next.add(rowKey)
      }
      return next
    })
  }

  function refreshProject(): Promise<void> {
    const target = { executionHostId, repoId: repo.id }
    return runProjectAction(setRefreshing, async () => {
      const { discoveredRepos } = await arbiterWorkspaceClient.rescanSourceRepos(target)
      // 快照异步回读期间，选仓入口先使用本次重扫结果。
      const previous = getArbiterSnapshot(executionHostId)?.projects[repo.id]
      if (previous) {
        setScan({ previous, current: { ...previous, discoveredRepos } })
      }
      await arbiterWorkspaceClient.syncWorktreeContainers(target)
      emitArbiterWorkspacesChanged(target)
      await appStoreActions.fetchWorktrees(repo.id, {
        executionHostId,
        forceFresh: true,
        requireAuthoritative: true
      })
    })
  }

  const [dialog, setDialog] = useState<'virtual' | 'physical' | 'settings' | null>(null)
  const close = (): void => setDialog(null)
  const openRemoveProject = (): void => {
    appStoreActions.openModal('confirm-remove-folder', {
      repoId: repo.id,
      displayName: repo.displayName,
      hostId: executionHostId
    })
  }
  const actions: ArbiterProjectHeaderAction[] = project
    ? [
        {
          label: t('arbiter.project.newVirtual', 'New session group'),
          icon: Layers,
          open: () => setDialog('virtual'),
          disabled: refreshing
        },
        {
          label: t('arbiter.project.newPhysical', 'New task folder'),
          icon: FolderPlus,
          open: () => setDialog('physical'),
          disabled: refreshing
        },
        {
          label: t('arbiter.project.refresh', 'Refresh source repos and task folders'),
          icon: RefreshCw,
          open: () => void refreshProject(),
          disabled: refreshing
        },
        {
          label: t('arbiter.project.settings', 'Aggregate project settings'),
          icon: Settings,
          open: () => setDialog('settings'),
          disabled: false
        }
      ]
    : [
        {
          label: t('arbiter.project.newWorkspace', 'New workspace'),
          icon: Plus,
          disabled: false,
          open: () => openHeaderCreateComposer(repo, { pinHost: true, hostLocalized: true })
        }
      ]

  const physicalRows: WorktreeRow[] = []
  const virtualRows: WorktreeRow[] = []
  if (project) {
    for (const row of rows) {
      if (isPhysicalArbiterWorkspaceRow(repo, row.worktree, snapshot)) {
        physicalRows.push(row)
      } else {
        virtualRows.push(row)
      }
    }
  }
  const reorderableCount = rows.filter(({ worktree }) => !worktree.isMainWorktree).length
  const renderRow = (
    row: WorktreeRow,
    dragGroup: ArbiterWorkspaceDragGroup | null,
    canDragRow: boolean,
    indented: boolean
  ): React.JSX.Element => (
    <ArbiterWorkspaceRowItem
      key={row.rowKey}
      executionHostId={executionHostId}
      repo={repo}
      project={project}
      workspace={project ? snapshot?.workspaces[row.worktree.id] : undefined}
      row={row}
      active={activeKey === row.rowKey}
      dragGroup={dragGroup}
      canDragRow={canDragRow}
      canAcceptDrop={dragGroup !== null && draggedWorkspaceGroup === dragGroup}
      isDraggingRow={draggedWorkspaceRowKey === row.rowKey}
      dropPosition={
        workspaceDropIndicator?.rowKey === row.rowKey ? workspaceDropIndicator.position : null
      }
      rowCollapsed={collapsedRows.has(row.rowKey)}
      indented={indented}
      ambiguousIds={ambiguousIds}
      onSelect={onSelect}
      onToggleRowCollapse={() => toggleRowCollapse(row.rowKey)}
      onDragStartWorkspace={onDragStartWorkspace}
      onDragOverWorkspace={onDragOverWorkspace}
      onDropWorkspace={onDropWorkspace}
      onDragEndWorkspace={onDragEndWorkspace}
    />
  )

  return (
    <div
      role="group"
      aria-label={repo.displayName}
      onDragLeave={(event) => {
        if (
          draggedWorkspaceGroup !== null &&
          !(
            event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)
          )
        ) {
          onClearWorkspaceDropIndicator()
        }
      }}
    >
      <ArbiterProjectHeaderRow
        sectionKey={sectionKey}
        executionHostId={executionHostId}
        repo={repo}
        collapsed={collapsed}
        refreshing={refreshing}
        canReorder={canReorder}
        isDragging={isDragging}
        dropPosition={dropPosition}
        actions={actions}
        onToggle={onToggle}
        onRemoveProject={openRemoveProject}
        onDragStartProject={onDragStartProject}
        onDragOverProject={onDragOverProject}
        onDropProject={onDropProject}
        onDragEndProject={onDragEndProject}
      />
      {!collapsed &&
        (project ? (
          <>
            {virtualRows.length > 0 && (
              <div className="mb-1 ml-2">
                <div className="flex items-center text-muted-foreground">
                  <Button
                    type="button"
                    variant="ghost-inset"
                    size="xs"
                    className="min-w-0 flex-1 justify-start"
                    aria-expanded={virtualGroupExpanded}
                    onClick={onToggleVirtualGroup}
                  >
                    {virtualGroupExpanded ? <ChevronDown /> : <ChevronRight />}
                    <span className="truncate">
                      {t('arbiter.project.sessionGroups', 'Session groups ({{count}})', {
                        count: virtualRows.length
                      })}
                    </span>
                  </Button>
                </div>
                {virtualGroupExpanded && (
                  <div className="mt-0.5 ml-2.5 border-l border-sidebar-border pl-1">
                    {virtualRows.map((row) =>
                      renderRow(row, 'virtual', virtualRows.length > 1, true)
                    )}
                  </div>
                )}
              </div>
            )}
            {physicalRows.length > 0 && (
              <div className="mb-1 ml-2">
                <div className="flex items-center text-muted-foreground">
                  <Button
                    type="button"
                    variant="ghost-inset"
                    size="xs"
                    className="min-w-0 flex-1 justify-start"
                    aria-expanded={physicalGroupExpanded}
                    onClick={onTogglePhysicalGroup}
                  >
                    {physicalGroupExpanded ? <ChevronDown /> : <ChevronRight />}
                    <span className="truncate">
                      {t('arbiter.project.workspacesGroup', 'Task folders ({{count}})', {
                        count: physicalRows.length
                      })}
                    </span>
                  </Button>
                </div>
                {physicalGroupExpanded && (
                  <div className="mt-0.5 ml-2.5 border-l border-sidebar-border pl-1">
                    {physicalRows.map((row) =>
                      renderRow(row, 'physical', physicalRows.length > 1, true)
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        ) : (
          rows.map((row) => {
            const protectedMain = row.worktree.isMainWorktree
            return renderRow(
              row,
              protectedMain ? null : 'virtual',
              !protectedMain && reorderableCount > 1,
              false
            )
          })
        ))}
      {project && dialog === 'virtual' && (
        <ArbiterVirtualWorkspaceDialog
          executionHostId={executionHostId}
          repo={repo}
          project={project}
          onClose={close}
        />
      )}
      {project && dialog === 'settings' && (
        <ArbiterProjectSettingsDialog
          project={project}
          executionHostId={executionHostId}
          onClose={close}
          onRemoveProject={openRemoveProject}
        />
      )}
      {project && dialog === 'physical' && (
        <ArbiterRepoPickerDialog
          project={project}
          executionHostId={executionHostId}
          onClose={close}
        />
      )}
    </div>
  )
}
