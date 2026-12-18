import type { LucideIcon } from 'lucide-react'
import { ChevronDown, ChevronRight, MoreHorizontal, RefreshCw, Trash2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { ExecutionHostId } from '../../../../shared/arbiter/types'
import { getExecutionHostLabel } from '../../../../shared/execution-host/execution-host'
import { hasNativeFileDragTypes } from '../../../../shared/file-import/native-file-drop'
import type { Repo } from '../../../../shared/repository/repo-types'

const ARBITER_PROJECT_DRAG_TYPE = 'application/x-arbiter-project-key'

export type ArbiterProjectHeaderAction = {
  label: string
  icon: LucideIcon
  open: () => void
  disabled: boolean
}

type Props = {
  sectionKey: string
  executionHostId: ExecutionHostId
  repo: Repo
  collapsed: boolean
  refreshing: boolean
  canReorder: boolean
  isDragging: boolean
  dropPosition: 'before' | 'after' | null
  actions: readonly ArbiterProjectHeaderAction[]
  onToggle: () => void
  onRemoveProject: () => void
  onDragStartProject: (key: string) => void
  onDragOverProject: (key: string, position: 'before' | 'after') => void
  onDropProject: (key: string, position: 'before' | 'after') => void
  onDragEndProject: () => void
}

export function ArbiterProjectHeaderRow({
  sectionKey,
  executionHostId,
  repo,
  collapsed,
  refreshing,
  canReorder,
  isDragging,
  dropPosition,
  actions,
  onToggle,
  onRemoveProject,
  onDragStartProject,
  onDragOverProject,
  onDropProject,
  onDragEndProject
}: Props): React.JSX.Element {
  const t = useTranslate()
  const moreLabel = t('arbiter.project.moreActions', 'More project actions')
  const removeLabel = t('arbiter.project.remove', 'Remove project')
  const isArbiterProjectDrag = (types: readonly string[]): boolean =>
    canReorder && !hasNativeFileDragTypes(types) && types.includes(ARBITER_PROJECT_DRAG_TYPE)
  const dropPositionOf = (event: React.DragEvent<HTMLDivElement>): 'before' | 'after' => {
    const rect = event.currentTarget.getBoundingClientRect()
    return event.clientY < rect.top + rect.height / 2 ? 'before' : 'after'
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          draggable={canReorder}
          onDragStart={(event) => {
            if (!canReorder) {
              return
            }
            event.dataTransfer.effectAllowed = 'move'
            event.dataTransfer.setData(ARBITER_PROJECT_DRAG_TYPE, sectionKey)
            onDragStartProject(sectionKey)
          }}
          onDragOver={(event) => {
            if (!isArbiterProjectDrag(event.dataTransfer.types)) {
              return
            }
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            onDragOverProject(sectionKey, dropPositionOf(event))
          }}
          onDrop={(event) => {
            if (!isArbiterProjectDrag(event.dataTransfer.types)) {
              return
            }
            event.preventDefault()
            event.stopPropagation()
            onDropProject(sectionKey, dropPositionOf(event))
          }}
          onDragEnd={onDragEndProject}
          className={cn('relative flex items-center gap-0.5', isDragging && 'opacity-50')}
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
          <Button
            variant="ghost-inset"
            size="sm"
            className="min-w-0 flex-1 justify-start"
            aria-expanded={!collapsed}
            onClick={onToggle}
          >
            {collapsed ? <ChevronRight /> : <ChevronDown />}
            <span className="truncate">{repo.displayName}</span>
            {executionHostId !== 'local' && (
              <span className="truncate text-xs text-muted-foreground">
                {getExecutionHostLabel(executionHostId)}
              </span>
            )}
          </Button>
          {actions.map(({ label, open, icon: Icon, disabled }) => (
            <Tooltip key={label}>
              <TooltipTrigger asChild>
                <Button
                  size="icon-xs"
                  variant="ghost-inset"
                  aria-label={label}
                  disabled={disabled}
                  onClick={open}
                >
                  <Icon
                    className={
                      Icon === RefreshCw && refreshing ? 'motion-safe:animate-spin' : undefined
                    }
                  />
                </Button>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {label}
              </TooltipContent>
            </Tooltip>
          ))}
          <DropdownMenu modal={false}>
            <Tooltip>
              <TooltipTrigger asChild>
                <DropdownMenuTrigger asChild>
                  <Button size="icon-xs" variant="ghost-inset" aria-label={moreLabel}>
                    <MoreHorizontal />
                  </Button>
                </DropdownMenuTrigger>
              </TooltipTrigger>
              <TooltipContent side="top" sideOffset={4}>
                {moreLabel}
              </TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="end">
              {actions.map(({ label, open, icon: Icon, disabled }) => (
                <DropdownMenuItem key={label} disabled={disabled} onSelect={open}>
                  <Icon />
                  {label}
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem variant="destructive" onSelect={onRemoveProject}>
                <Trash2 />
                {removeLabel}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        {actions.map(({ label, open, icon: Icon, disabled }) => (
          <ContextMenuItem key={label} disabled={disabled} onSelect={open}>
            <Icon />
            {label}
          </ContextMenuItem>
        ))}
        <ContextMenuSeparator />
        <ContextMenuItem variant="destructive" onSelect={onRemoveProject}>
          <Trash2 />
          {removeLabel}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}
