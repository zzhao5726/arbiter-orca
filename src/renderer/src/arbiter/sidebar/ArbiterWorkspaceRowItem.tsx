import WorktreeCard from '@/components/sidebar/workspace-card/surface/WorktreeCard'
import { getWorktreeOptionId } from '@/components/sidebar/worktree-list/rows/option-dom'
import { cn } from '@/lib/class-names'
import type {
  ArbiterAggregateProject,
  ArbiterWorkspaceExt,
  ExecutionHostId
} from '../../../../shared/arbiter/types'
import { hasNativeFileDragTypes } from '../../../../shared/file-import/native-file-drop'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeRow } from '../../../../shared/sidebar-list/row-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { ArbiterAggregateWorkspaceRow } from './ArbiterAggregateWorkspaceRow'
import {
  ARBITER_WORKSPACE_DRAG_TYPE,
  type ArbiterWorkspaceDragGroup
} from './arbiter-workspace-drag'

type Props = {
  executionHostId: ExecutionHostId
  repo: Repo
  project?: ArbiterAggregateProject
  workspace?: ArbiterWorkspaceExt
  row: WorktreeRow
  active: boolean
  dragGroup: ArbiterWorkspaceDragGroup | null
  canDragRow: boolean
  canAcceptDrop: boolean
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

export function ArbiterWorkspaceRowItem({
  executionHostId,
  repo,
  project,
  workspace,
  row,
  active,
  dragGroup,
  canDragRow,
  canAcceptDrop,
  isDraggingRow,
  dropPosition,
  ambiguousIds,
  onSelect,
  onDragStartWorkspace,
  onDragOverWorkspace,
  onDropWorkspace,
  onDragEndWorkspace
}: Props): React.JSX.Element {
  const { worktree, rowKey, sectionKey } = row
  const canDropTypes = (types: readonly string[]): boolean =>
    canAcceptDrop && !hasNativeFileDragTypes(types) && types.includes(ARBITER_WORKSPACE_DRAG_TYPE)

  if (project) {
    return (
      <ArbiterAggregateWorkspaceRow
        executionHostId={executionHostId}
        project={project}
        workspace={workspace}
        row={row}
        active={active}
        dragGroup={dragGroup}
        canDragRow={canDragRow}
        canDropTypes={canDropTypes}
        isDraggingRow={isDraggingRow}
        dropPosition={dropPosition}
        ambiguousIds={ambiguousIds}
        onSelect={onSelect}
        onDragStartWorkspace={onDragStartWorkspace}
        onDragOverWorkspace={onDragOverWorkspace}
        onDropWorkspace={onDropWorkspace}
        onDragEndWorkspace={onDragEndWorkspace}
      />
    )
  }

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
      className={cn('relative', isDraggingRow && 'opacity-50')}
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
        draggable={canDragRow}
        onDragStart={(event) => {
          if (!canDragRow || !dragGroup) {
            return
          }
          if (
            event.target instanceof Element &&
            event.target.closest('input, textarea, [contenteditable="true"]')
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
        <WorktreeCard
          repo={repo}
          worktree={worktree}
          isActive={active}
          activationRowKey={rowKey}
          renameRowKey={rowKey}
          hideRepoBadge
          nativeDragEnabled={false}
          compactLine={false}
          onActivate={() => onSelect(worktree)}
        />
      </div>
    </div>
  )
}
