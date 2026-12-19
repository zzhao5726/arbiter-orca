import { ChevronDown, ChevronRight, Terminal } from 'lucide-react'
import WorktreeCardAgents from '@/components/sidebar/workspace-card/activity/WorktreeCardAgents'
import WorktreeCard from '@/components/sidebar/workspace-card/surface/WorktreeCard'
import { getWorktreeOptionId } from '@/components/sidebar/worktree-list/rows/option-dom'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { isUnifiedTabOwnedByWorktree } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import type {
  ArbiterAggregateProject,
  ArbiterWorkspaceExt,
  ExecutionHostId
} from '../../../../shared/arbiter/types'
import { hasNativeFileDragTypes } from '../../../../shared/file-import/native-file-drop'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeRow } from '../../../../shared/sidebar-list/row-types'
import type { Worktree } from '../../../../shared/worktree/types'
import {
  ARBITER_WORKSPACE_DRAG_TYPE,
  type ArbiterWorkspaceDragGroup
} from './arbiter-workspace-drag'
import { ArbiterPhysicalWorkspaceSubRepos } from './ArbiterPhysicalWorkspaceSubRepos'

type Props = {
  executionHostId: ExecutionHostId
  repo: Repo
  project?: ArbiterAggregateProject
  workspace?: ArbiterWorkspaceExt
  row: WorktreeRow
  active: boolean
  protectedDefault: boolean
  dragGroup: ArbiterWorkspaceDragGroup | null
  canDragRow: boolean
  canAcceptDrop: boolean
  isDraggingRow: boolean
  dropPosition: 'before' | 'after' | null
  rowCollapsed: boolean
  indented: boolean
  ambiguousIds: ReadonlySet<string>
  onSelect: (worktree: Worktree) => void
  onToggleRowCollapse: () => void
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
  protectedDefault,
  dragGroup,
  canDragRow,
  canAcceptDrop,
  isDraggingRow,
  dropPosition,
  rowCollapsed,
  indented,
  ambiguousIds,
  onSelect,
  onToggleRowCollapse,
  onDragStartWorkspace,
  onDragOverWorkspace,
  onDropWorkspace,
  onDragEndWorkspace
}: Props): React.JSX.Element {
  const t = useTranslate()
  const { worktree, rowKey, sectionKey } = row
  const workspaceLabel = worktree.displayName || worktree.id
  const canDropTypes = (types: readonly string[]): boolean =>
    canAcceptDrop && !hasNativeFileDragTypes(types) && types.includes(ARBITER_WORKSPACE_DRAG_TYPE)
  const card = (
    <WorktreeCard
      repo={repo}
      worktree={worktree}
      isActive={active}
      activationRowKey={rowKey}
      renameRowKey={rowKey}
      hideRepoBadge
      nativeDragEnabled={false}
      affiliateListMode={protectedDefault}
      compactLine={!!project}
      onActivate={() => onSelect(worktree)}
    />
  )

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
      className={cn('relative mb-1', indented ? 'ml-0' : 'ml-2', isDraggingRow && 'opacity-50')}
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
            event.target.closest(
              'input, textarea, [contenteditable="true"], [data-arbiter-row-collapse]'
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
        {project ? (
          <div className="flex min-w-0 items-center">
            <Button
              type="button"
              variant="ghost-muted-inset"
              size="icon-xs"
              draggable={false}
              data-arbiter-row-collapse=""
              aria-expanded={!rowCollapsed}
              aria-label={
                rowCollapsed
                  ? t('arbiter.project.expandWorkspace', 'Expand {{name}}', {
                      name: workspaceLabel
                    })
                  : t('arbiter.project.collapseWorkspace', 'Collapse {{name}}', {
                      name: workspaceLabel
                    })
              }
              onPointerDown={(event) => event.stopPropagation()}
              onClick={(event) => {
                event.stopPropagation()
                onToggleRowCollapse()
              }}
            >
              {rowCollapsed ? <ChevronRight /> : <ChevronDown />}
            </Button>
            <div className="min-w-0 flex-1">{card}</div>
          </div>
        ) : (
          card
        )}
      </div>
      {project && !rowCollapsed && (
        <>
          {workspace?.kind === 'physical' && (
            <ArbiterPhysicalWorkspaceSubRepos
              executionHostId={executionHostId}
              project={project}
              workspace={workspace}
              worktree={worktree}
            />
          )}
          <WorkspaceActivity
            worktree={worktree}
            executionHostId={executionHostId}
            ambiguousIds={ambiguousIds}
          />
        </>
      )}
    </div>
  )
}

function WorkspaceActivity({
  worktree,
  executionHostId,
  ambiguousIds
}: {
  worktree: Worktree
  executionHostId: ExecutionHostId
  ambiguousIds: ReadonlySet<string>
}): React.JSX.Element {
  const tabs = useAppStoreEntry('unifiedTabsByWorktree', worktree.id)
  return (
    <div className="ml-4">
      {tabs?.map((tab) => {
        if (
          tab.contentType !== 'terminal' ||
          !isUnifiedTabOwnedByWorktree(tab, worktree, ambiguousIds)
        ) {
          return null
        }
        return (
          <Button
            key={tab.id}
            size="xs"
            variant="ghost-muted-inset"
            className="flex w-full justify-start"
            onClick={() =>
              revealTerminalPane({
                worktreeId: worktree.id,
                executionHostId,
                tabId: tab.entityId,
                leafId: null
              })
            }
          >
            <Terminal />
            <span className="truncate">{tab.customLabel || tab.label}</span>
          </Button>
        )
      })}
      <WorktreeCardAgents worktreeId={worktree.id} executionHostId={executionHostId} />
    </div>
  )
}
