import { LoaderCircle } from 'lucide-react'
import { useCallback, useEffect, useMemo, useState } from 'react'
import WorktreeContextMenu from '@/components/sidebar/workspace-actions/context-menu/WorktreeContextMenu'
import { useIsWorktreePickingSendTarget } from '@/components/sidebar/workspace-card/activity/use-worktree-agent-send-targets'
import { useWorktreeAgentRows } from '@/components/sidebar/workspace-card/activity/useWorktreeAgentRows'
import {
  useHostScopedWorktreeActivityStatuses,
  worktreeActivityKey
} from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'
import { useWorktreeAgentExpansionState } from '@/components/sidebar/workspace-card/activity/worktree-card-agents-expansion-state'
import { isEventTargetInsideCurrentTarget } from '@/components/sidebar/workspace-card/controller/worktree-card-dom-events'
import { shouldBeginWorktreeRename } from '@/components/sidebar/workspace-card/controller/worktree-card-model'
import { WorktreeTitleInlineRename } from '@/components/sidebar/workspace-card/identity/WorktreeTitleInlineRename'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { WORKTREE_CARD_SURFACE_CLASS_NAME } from '@/components/sidebar/workspace-card/surface/worktree-card-frame-geometry'
import {
  noteWorktreeRowHoverEnd,
  noteWorktreeRowHoverStart,
  noteWorktreeRowPress
} from '@/components/sidebar/workspace-card/surface/worktree-row-hover-prewarm'
import { getWorktreeOptionId } from '@/components/sidebar/worktree-list/rows/option-dom'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale } from '@/i18n/use-translate'
import { buildAgentRowLineageTree } from '@/lib/agent-status/presentation/agent-row-lineage-model'
import { cn } from '@/lib/class-names'
import { useNow } from '@/lib/window-activity/use-now'
import { activateWorktreeFromSidebar } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { isUnifiedTabOwnedByWorktree } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { appStoreActions } from '@/store/actions'
import {
  selectActivityStampsFor,
  selectWorkspaceLastActivityAt
} from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { getDeleteStateForWorktreeHost } from '@/store/slices/worktrees/teardown/worktree-delete-state-host-match'
import { useAppStoreEntry, useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import type {
  ArbiterAggregateProject,
  ArbiterWorkspaceExt,
  ExecutionHostId
} from '../../../../shared/arbiter/types'
import type { WorktreeRow } from '../../../../shared/sidebar-list/row-types'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  ARBITER_WORKSPACE_DRAG_TYPE,
  type ArbiterWorkspaceDragGroup
} from './arbiter-workspace-drag'
import { ArbiterPhysicalWorkspaceSubRepos } from './ArbiterPhysicalWorkspaceSubRepos'
import {
  ArbiterWorkspaceAgentChip,
  ArbiterWorkspaceExpandedActivity,
  ArbiterWorkspaceTerminalChip
} from './ArbiterWorkspaceActivity'

type Props = {
  executionHostId: ExecutionHostId
  project: ArbiterAggregateProject
  workspace?: ArbiterWorkspaceExt
  row: WorktreeRow
  active: boolean
  dragGroup: ArbiterWorkspaceDragGroup | null
  canDragRow: boolean
  canDropTypes: (types: readonly string[]) => boolean
  isDraggingRow: boolean
  dropPosition: 'before' | 'after' | null
  ambiguousIds: ReadonlySet<string>
  onSelect: (worktree: Worktree) => void
  onDragStartWorkspace: (rowKey: string, group: ArbiterWorkspaceDragGroup) => void
  onDragOverWorkspace: (rowKey: string, position: 'before' | 'after') => void
  onDropWorkspace: (rowKey: string, position: 'before' | 'after') => void
  onDragEndWorkspace: () => void
}

function dropPositionOf(event: React.DragEvent<HTMLDivElement>): 'before' | 'after' {
  const rect = event.currentTarget.getBoundingClientRect()
  return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
}

export function ArbiterAggregateWorkspaceRow({
  executionHostId,
  project,
  workspace,
  row,
  active,
  dragGroup,
  canDragRow,
  canDropTypes,
  isDraggingRow,
  dropPosition,
  ambiguousIds,
  onSelect,
  onDragStartWorkspace,
  onDragOverWorkspace,
  onDropWorkspace,
  onDragEndWorkspace
}: Props): React.JSX.Element {
  const intlLocale = useIntlLocale()
  const { worktree, rowKey, sectionKey } = row
  const workspaceLabel = worktree.displayName || worktree.id
  const isPhysical = workspace?.kind === 'physical'

  const statusRefs = useMemo(
    () => [{ id: worktree.id, hostId: executionHostId }],
    [worktree.id, executionHostId]
  )
  const statusMap = useHostScopedWorktreeActivityStatuses(statusRefs)
  const status = statusMap.get(worktreeActivityKey(statusRefs[0])) ?? 'inactive'

  const agentRows = useWorktreeAgentRows(worktree.id, true, executionHostId)
  const rootAgents = useMemo(() => buildAgentRowLineageTree(agentRows).rootRows, [agentRows])
  const hasAgents = rootAgents.length > 0

  const unifiedTabs = useAppStoreEntry('unifiedTabsByWorktree', worktree.id)
  const terminalTabs = useMemo(
    () =>
      (unifiedTabs ?? []).filter(
        (tab) =>
          tab.contentType === 'terminal' && isUnifiedTabOwnedByWorktree(tab, worktree, ambiguousIds)
      ),
    [unifiedTabs, worktree, ambiguousIds]
  )

  const hasExpandableActivity = hasAgents || terminalTabs.length > 0
  const { compactRootListExpanded, toggleCompactRootList } = useWorktreeAgentExpansionState(
    worktree.id,
    executionHostId,
    hasExpandableActivity
  )
  const pickingSendTarget = useIsWorktreePickingSendTarget(worktree.id, hasAgents)
  const activityExpanded = hasExpandableActivity && (compactRootListExpanded || pickingSendTarget)

  const activityKey = useMemo(
    () => composeWorktreeHostIdentity(worktree.hostId ?? executionHostId, worktree.id),
    [worktree.hostId, executionHostId, worktree.id]
  )
  const activityAt = useAppStoreFields(
    ['worktreeActivityStamps', 'folderActivityStamps'],
    ({ worktreeActivityStamps, folderActivityStamps }) =>
      selectWorkspaceLastActivityAt(
        selectActivityStampsFor({ worktreeActivityStamps, folderActivityStamps }, worktree.id),
        worktree,
        activityKey
      )
  )
  const lastActivityAt = activityAt > 0 ? activityAt : null
  const now = useNow(30_000, lastActivityAt !== null)
  const timeLabel =
    lastActivityAt !== null ? formatUiShortTimeAgo(lastActivityAt, intlLocale, now) : null

  const shouldBeginRename = useAppStoreKey('renamingWorktreeId', (id) =>
    shouldBeginWorktreeRename(id, worktree.id, rowKey)
  )
  const isDeleting = useAppStoreKey('deleteStateByWorktreeId', (map) =>
    Boolean(getDeleteStateForWorktreeHost(worktree, map))
  )
  const [titleRenaming, setTitleRenaming] = useState(false)

  useEffect(() => () => noteWorktreeRowHoverEnd(worktree.id), [worktree.id])

  const handleRenameTitle = useCallback(
    async (displayName: string): Promise<void> => {
      await appStoreActions.updateWorktreeMeta(
        worktree.id,
        { displayName },
        { executionHostId: worktree.hostId ?? executionHostId }
      )
    },
    [executionHostId, worktree.hostId, worktree.id]
  )

  const handleCardClick = (event: React.MouseEvent<HTMLDivElement>): void => {
    if (
      isDeleting ||
      !isEventTargetInsideCurrentTarget(event.currentTarget, event.target) ||
      (event.target instanceof Element && event.target.closest('[data-arbiter-row-control]'))
    ) {
      return
    }
    const selection = window.getSelection()
    if (selection && selection.toString().length > 0) {
      const card = event.currentTarget
      const { anchorNode, focusNode } = selection
      if (
        (anchorNode instanceof Node && card.contains(anchorNode)) ||
        (focusNode instanceof Node && card.contains(focusNode))
      ) {
        return
      }
    }
    void activateWorktreeFromSidebar(worktree.id, executionHostId)
    onSelect(worktree)
  }

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (
      event.pointerType !== 'mouse' ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey ||
      active ||
      isDeleting ||
      (event.target instanceof Element && event.target.closest('[data-arbiter-row-control]'))
    ) {
      return
    }
    noteWorktreeRowPress(worktree.id)
  }

  const terminalChip = (
    <ArbiterWorkspaceTerminalChip
      worktreeId={worktree.id}
      executionHostId={executionHostId}
      terminalTabs={terminalTabs}
      hasAgents={hasAgents}
      expanded={activityExpanded}
      onToggleExpanded={toggleCompactRootList}
    />
  )
  const agentChip = (
    <ArbiterWorkspaceAgentChip
      rootAgents={rootAgents}
      workspaceLabel={workspaceLabel}
      expanded={activityExpanded}
      onToggleExpanded={toggleCompactRootList}
    />
  )
  const trailingStatus = isDeleting ? (
    <LoaderCircle className="size-3 shrink-0 animate-spin text-muted-foreground" />
  ) : timeLabel ? (
    <span className="shrink-0 text-3xs leading-none text-muted-foreground/70 tabular-nums">
      {timeLabel}
    </span>
  ) : null

  return (
    <div
      id={getWorktreeOptionId(rowKey)}
      role="option"
      aria-selected={active}
      aria-current={active ? 'page' : undefined}
      data-worktree-id={worktree.id}
      data-worktree-host-identity={rowKey}
      data-worktree-row-key={rowKey}
      data-worktree-section-key={sectionKey}
      onDragOver={(event) => {
        if (!canDropTypes(event.dataTransfer.types)) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        event.dataTransfer.dropEffect = 'move'
        onDragOverWorkspace(rowKey, dropPositionOf(event))
      }}
      onDrop={(event) => {
        if (!canDropTypes(event.dataTransfer.types)) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        onDropWorkspace(rowKey, dropPositionOf(event))
      }}
      className={cn('relative', isDraggingRow && 'opacity-50', activityExpanded && 'pb-1')}
    >
      {dropPosition && (
        <div
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-x-1 z-10 h-0.5 rounded-full bg-primary',
            dropPosition === 'before' ? 'top-0' : 'bottom-0'
          )}
        />
      )}
      <div
        draggable={canDragRow && !titleRenaming && !isDeleting}
        onDragStart={(event) => {
          if (!canDragRow || !dragGroup || titleRenaming || isDeleting) {
            return
          }
          if (
            event.target instanceof Element &&
            event.target.closest(
              'input, textarea, [contenteditable="true"], [data-arbiter-row-control]'
            )
          ) {
            event.preventDefault()
            return
          }
          event.stopPropagation()
          event.dataTransfer.effectAllowed = 'move'
          event.dataTransfer.setData(ARBITER_WORKSPACE_DRAG_TYPE, rowKey)
          onDragStartWorkspace(rowKey, dragGroup)
        }}
        onDragEnd={(event) => {
          event.stopPropagation()
          onDragEndWorkspace()
        }}
      >
        <WorktreeContextMenu
          worktree={worktree}
          onEditDetails={() =>
            appStoreActions.openModal('edit-meta', {
              worktreeId: worktree.id,
              repoId: worktree.repoId,
              executionHostId,
              currentDisplayName: worktree.displayName,
              currentComment: worktree.comment,
              focus: 'displayName',
              arbiterWorkspaceKind:
                workspace?.kind ?? (worktree.taskFolderRoot ? 'physical' : 'virtual')
            })
          }
        >
          <div
            data-worktree-card-surface="true"
            data-worktree-card-v2=""
            data-worktree-card-active={active ? 'primary' : undefined}
            aria-busy={isDeleting}
            onClick={handleCardClick}
            onPointerEnter={(event) => {
              if (event.pointerType === 'mouse' && !active && !isDeleting) {
                noteWorktreeRowHoverStart(worktree.id)
              }
            }}
            onPointerDown={handlePointerDown}
            onPointerLeave={() => noteWorktreeRowHoverEnd(worktree.id)}
            className={cn(
              WORKTREE_CARD_SURFACE_CLASS_NAME,
              'ml-0 flex flex-col px-2',
              isPhysical ? 'py-1.5' : 'py-1',
              !active && 'worktree-sidebar-card-hover',
              titleRenaming && '!border-transparent !bg-transparent !shadow-none !ring-0',
              isDeleting && 'cursor-not-allowed opacity-50 grayscale'
            )}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <StatusIndicator status={status} tooltipSide="right" />
              <div className="min-w-0 flex-1">
                <WorktreeTitleInlineRename
                  displayName={workspaceLabel}
                  disabled={isDeleting}
                  showUnreadEmphasis={Boolean(worktree.isUnread)}
                  className="text-[13px] leading-5"
                  editingClassName="flex-1"
                  onEditingChange={setTitleRenaming}
                  onRename={handleRenameTitle}
                  beginEditing={shouldBeginRename}
                  onBeginEditingConsumed={() => appStoreActions.setRenamingWorktreeId(null)}
                />
              </div>
              {isPhysical ? (
                trailingStatus
              ) : (
                <div className="flex shrink-0 items-center gap-1.5">
                  {terminalChip}
                  {agentChip}
                  {trailingStatus}
                </div>
              )}
            </div>
            {isPhysical && workspace && (
              <div className="mt-1 flex min-w-0 items-center gap-1.5 pl-[18px]">
                <ArbiterPhysicalWorkspaceSubRepos
                  executionHostId={executionHostId}
                  project={project}
                  workspace={workspace}
                  worktree={worktree}
                />
                {agentChip}
                {terminalChip}
              </div>
            )}
          </div>
        </WorktreeContextMenu>
      </div>
      {activityExpanded && (
        <ArbiterWorkspaceExpandedActivity
          worktreeId={worktree.id}
          executionHostId={executionHostId}
          terminalTabs={terminalTabs}
          hasAgents={hasAgents}
        />
      )}
    </div>
  )
}
