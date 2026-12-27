import { ChevronDown, Terminal } from 'lucide-react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { summarizeAgents } from '@/components/sidebar/workspace-card/activity/worktree-card-agent-summary'
import WorktreeCardAgents from '@/components/sidebar/workspace-card/activity/WorktreeCardAgents'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { cn } from '@/lib/class-names'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import type { ExecutionHostId } from '../../../../shared/arbiter/types'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'

function stopControlPropagation(event: React.SyntheticEvent): void {
  event.stopPropagation()
}

function stopControlKeyPropagation(event: React.KeyboardEvent<HTMLButtonElement>): void {
  if (event.key === 'Enter' || event.key === ' ') {
    event.stopPropagation()
  }
}

const CHIP_BASE =
  'inline-flex h-[18px] shrink-0 cursor-pointer items-center gap-1 rounded px-1.5 text-3xs font-medium leading-none tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring'
const CHIP_IDLE =
  'bg-worktree-sidebar-foreground/[0.06] text-muted-foreground hover:bg-worktree-sidebar-foreground/[0.11] hover:text-worktree-sidebar-foreground'
const CHIP_OPEN = 'bg-worktree-sidebar-foreground/12 text-worktree-sidebar-foreground'

export function ArbiterWorkspaceTerminalChip({
  worktreeId,
  executionHostId,
  terminalTabs,
  hasAgents,
  expanded,
  onToggleExpanded
}: {
  worktreeId: string
  executionHostId: ExecutionHostId
  terminalTabs: readonly Tab[]
  hasAgents: boolean
  expanded: boolean
  onToggleExpanded: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (terminalTabs.length === 0) {
    return null
  }
  const singleTerminalOnly = !hasAgents && terminalTabs.length === 1
  const terminalLabel =
    terminalTabs.length === 1
      ? terminalTabs[0].customLabel || terminalTabs[0].label
      : t('arbiter.project.terminalsCount', '{{count}} terminals', {
          count: terminalTabs.length
        })
  return (
    <button
      type="button"
      draggable={false}
      data-arbiter-row-control=""
      aria-expanded={singleTerminalOnly ? undefined : expanded}
      aria-label={terminalLabel}
      title={terminalLabel}
      onPointerDown={stopControlPropagation}
      onDoubleClick={stopControlPropagation}
      onKeyDown={stopControlKeyPropagation}
      onClick={(event) => {
        event.stopPropagation()
        if (singleTerminalOnly) {
          revealTerminalPane({
            worktreeId,
            executionHostId,
            tabId: terminalTabs[0].entityId,
            leafId: null
          })
        } else {
          onToggleExpanded()
        }
      }}
      className={cn(CHIP_BASE, !singleTerminalOnly && expanded ? CHIP_OPEN : CHIP_IDLE)}
    >
      <Terminal className="size-2.5 shrink-0" aria-hidden="true" />
      {terminalTabs.length > 1 && <span>×{terminalTabs.length}</span>}
    </button>
  )
}

export function ArbiterWorkspaceAgentChip({
  rootAgents,
  workspaceLabel,
  expanded,
  onToggleExpanded
}: {
  rootAgents: readonly DashboardAgentRow[]
  workspaceLabel: string
  expanded: boolean
  onToggleExpanded: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  if (rootAgents.length === 0) {
    return null
  }
  const badgeAgentTypes: DashboardAgentRow['agentType'][] = []
  for (const agent of rootAgents) {
    if (!badgeAgentTypes.includes(agent.agentType)) {
      badgeAgentTypes.push(agent.agentType)
      if (badgeAgentTypes.length >= 2) {
        break
      }
    }
  }
  const agentSummary = summarizeAgents(rootAgents, workspaceLabel, t)
  return (
    <button
      type="button"
      draggable={false}
      data-arbiter-row-control=""
      aria-expanded={expanded}
      aria-label={agentSummary}
      title={agentSummary}
      onPointerDown={stopControlPropagation}
      onDoubleClick={stopControlPropagation}
      onKeyDown={stopControlKeyPropagation}
      onClick={(event) => {
        event.stopPropagation()
        onToggleExpanded()
      }}
      className={cn(CHIP_BASE, expanded ? CHIP_OPEN : CHIP_IDLE)}
    >
      <span className="inline-flex items-center gap-0.5">
        {badgeAgentTypes.map((agentType) => (
          <AgentTypeIcon
            key={agentType}
            agentType={agentType}
            size={11}
            className="size-[11px] shrink-0"
          />
        ))}
      </span>
      {rootAgents.length > 1 && <span>×{rootAgents.length}</span>}
      <ChevronDown
        aria-hidden="true"
        className={cn(
          'size-2.5 shrink-0 opacity-60 transition-transform motion-reduce:transition-none',
          !expanded && '-rotate-90'
        )}
      />
    </button>
  )
}

export function ArbiterWorkspaceExpandedActivity({
  worktreeId,
  executionHostId,
  terminalTabs,
  hasAgents
}: {
  worktreeId: string
  executionHostId: ExecutionHostId
  terminalTabs: readonly Tab[]
  hasAgents: boolean
}): React.JSX.Element {
  return (
    <div className="mt-0.5 space-y-0.5 pr-0.5 pl-3">
      {terminalTabs.map((tab) => (
        <Button
          key={tab.id}
          type="button"
          size="xs"
          variant="ghost-muted-inset"
          className="flex w-full justify-start"
          onClick={() =>
            revealTerminalPane({
              worktreeId,
              executionHostId,
              tabId: tab.entityId,
              leafId: null
            })
          }
        >
          <Terminal />
          <span className="truncate">{tab.customLabel || tab.label}</span>
        </Button>
      ))}
      {hasAgents && (
        <WorktreeCardAgents
          worktreeId={worktreeId}
          executionHostId={executionHostId}
          newCardStyle
          className="mt-0"
        />
      )}
    </div>
  )
}
