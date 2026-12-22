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
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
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
  const newVirtualAction: ArbiterProjectHeaderAction = {
    label: t('arbiter.project.newVirtual', 'New session group'),
    icon: Layers,
    open: () => setDialog('virtual'),
    disabled: refreshing
  }
  const newPhysicalAction: ArbiterProjectHeaderAction = {
    label: t('arbiter.project.newPhysical', 'New task folder'),
    icon: FolderPlus,
    open: () => setDialog('physical'),
    disabled: refreshing
  }
  const refreshAction: ArbiterProjectHeaderAction = {
    label: t('arbiter.project.refresh', 'Refresh source repos and task folders'),
    icon: RefreshCw,
    open: () => void refreshProject(),
    disabled: refreshing
  }
  const settingsAction: ArbiterProjectHeaderAction = {
    label: t('arbiter.project.settings', 'Aggregate project settings'),
    icon: Settings,
    open: () => setDialog('settings'),
    disabled: false
  }
  const newWorkspaceAction: ArbiterProjectHeaderAction = {
    label: t('arbiter.project.newWorkspace', 'New workspace'),
    icon: Plus,
    disabled: false,
    open: () => openHeaderCreateComposer(repo, { pinHost: true, hostLocalized: true })
  }
  const inlineActions: ArbiterProjectHeaderAction[] = project
    ? [refreshAction]
    : [newWorkspaceAction]
  const menuActions: ArbiterProjectHeaderAction[] = project
    ? [newVirtualAction, newPhysicalAction, refreshAction, settingsAction]
    : [newWorkspaceAction]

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
    canDragRow: boolean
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
      ambiguousIds={ambiguousIds}
      onSelect={onSelect}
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
      className="not-first:mt-3"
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
        inlineActions={inlineActions}
        menuActions={menuActions}
        onToggle={onToggle}
        onRemoveProject={openRemoveProject}
        onDragStartProject={onDragStartProject}
        onDragOverProject={onDragOverProject}
        onDropProject={onDropProject}
        onDragEndProject={onDragEndProject}
      />
      {!collapsed &&
        (project ? (
          <div className="mt-0.5 space-y-1">
            {virtualRows.length > 0 && (
              <ArbiterDirectoryGroup
                label={t('arbiter.project.sessionGroups', 'Session groups')}
                count={virtualRows.length}
                expanded={virtualGroupExpanded}
                addLabel={newVirtualAction.label}
                disabled={refreshing}
                onToggle={onToggleVirtualGroup}
                onAdd={newVirtualAction.open}
              >
                {virtualRows.map((row) => renderRow(row, 'virtual', virtualRows.length > 1))}
              </ArbiterDirectoryGroup>
            )}
            {physicalRows.length > 0 && (
              <ArbiterDirectoryGroup
                label={t('arbiter.project.workspacesGroup', 'Task folders')}
                count={physicalRows.length}
                expanded={physicalGroupExpanded}
                addLabel={newPhysicalAction.label}
                disabled={refreshing}
                onToggle={onTogglePhysicalGroup}
                onAdd={newPhysicalAction.open}
              >
                {physicalRows.map((row) => renderRow(row, 'physical', physicalRows.length > 1))}
              </ArbiterDirectoryGroup>
            )}
          </div>
        ) : (
          <div className="mt-0.5 space-y-0.5 pl-1">
            {rows.map((row) => {
              const protectedMain = row.worktree.isMainWorktree
              return renderRow(
                row,
                protectedMain ? null : 'virtual',
                !protectedMain && reorderableCount > 1
              )
            })}
          </div>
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

function ArbiterDirectoryGroup({
  label,
  count,
  expanded,
  addLabel,
  disabled,
  onToggle,
  onAdd,
  children
}: {
  label: string
  count: number
  expanded: boolean
  addLabel: string
  disabled: boolean
  onToggle: () => void
  onAdd: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <div>
      <div className="group/dir-header flex h-6 items-center gap-0.5 pr-0.5 pl-1.5">
        <button
          type="button"
          aria-expanded={expanded}
          onClick={onToggle}
          className="flex h-6 min-w-0 flex-1 cursor-pointer items-center gap-1 rounded-md px-1 text-left text-muted-foreground transition-colors hover:bg-worktree-sidebar-accent/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
        >
          {expanded ? (
            <ChevronDown className="size-3 shrink-0 opacity-75" />
          ) : (
            <ChevronRight className="size-3 shrink-0 opacity-75" />
          )}
          <span className="truncate text-2xs font-medium">{label}</span>
          <span className="shrink-0 text-2xs text-muted-foreground/60 tabular-nums">{count}</span>
        </button>
        <div className="flex shrink-0 items-center can-hover:pointer-events-none can-hover:opacity-0 can-hover:transition-opacity group-hover/dir-header:pointer-events-auto group-hover/dir-header:opacity-100 group-focus-within/dir-header:pointer-events-auto group-focus-within/dir-header:opacity-100">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost-muted-inset"
                size="icon-xs"
                disabled={disabled}
                aria-label={addLabel}
                onClick={onAdd}
              >
                <Plus />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {addLabel}
            </TooltipContent>
          </Tooltip>
        </div>
      </div>
      {expanded && (
        <div className="mt-0.5 ml-3 space-y-0.5 border-l border-worktree-sidebar-border/60 pl-1.5">
          {children}
        </div>
      )}
    </div>
  )
}
