import {
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Layers,
  Plus,
  RefreshCw,
  Settings,
  Terminal
} from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import WorktreeCardAgents from '@/components/sidebar/workspace-card/activity/WorktreeCardAgents'
import WorktreeCard from '@/components/sidebar/workspace-card/surface/WorktreeCard'
import { openHeaderCreateComposer } from '@/components/sidebar/worktree-list/rows/header-create-workspace-target'
import { getWorktreeOptionId } from '@/components/sidebar/worktree-list/rows/option-dom'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useRequiredField } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { activateWorktreeFromSidebar } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { isUnifiedTabOwnedByWorktree } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { appStoreActions } from '@/store/actions'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import type { ArbiterAggregateProject, ExecutionHostId } from '../../../../shared/arbiter/types'
import { getExecutionHostLabel } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { WorktreeRow } from '../../../../shared/sidebar-list/row-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { ArbiterProjectSettingsDialog } from '../dialogs/ArbiterProjectSettingsDialog'
import { ArbiterRepoPickerDialog } from '../dialogs/ArbiterRepoPickerDialog'
import {
  arbiterWorkspaceClient,
  emitArbiterWorkspacesChanged
} from '../runtime/arbiter-workspace-client'
import { getArbiterSnapshot, useArbiterWorkspaceStore } from '../store/use-arbiter-workspace-store'
import { ArbiterPhysicalWorkspaceSubRepos } from './ArbiterPhysicalWorkspaceSubRepos'

type Props = {
  executionHostId: ExecutionHostId
  repo: Repo
  rows: WorktreeRow[]
  collapsed: boolean
  onToggle: () => void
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
  executionHostId,
  repo,
  rows,
  collapsed,
  onToggle,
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

  const [dialog, setDialog] = useState<'settings' | 'physical' | null>(null)
  const close = (): void => setDialog(null)
  const actions = project
    ? [
        {
          label: t('arbiter.project.newPhysical', 'New physical workspace'),
          icon: FolderPlus,
          open: () => setDialog('physical'),
          disabled: refreshing
        },
        {
          label: t('arbiter.project.refresh', 'Refresh source repos and workspace containers'),
          icon: RefreshCw,
          open: () => void refreshProject(),
          disabled: refreshing
        },
        {
          label: t('arbiter.project.settings', 'Aggregate project settings'),
          icon: Settings,
          open: () => setDialog('settings')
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

  return (
    <div role="group" aria-label={repo.displayName}>
      <div className="flex items-center gap-0.5">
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
        {project && <VirtualWorkspaceCreator project={project} executionHostId={executionHostId} />}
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
      </div>
      {!collapsed &&
        rows.map(({ worktree, rowKey, sectionKey }) => {
          const workspace = project && snapshot?.workspaces[worktree.id]
          const active = activeKey === rowKey
          const protectedDefault =
            workspace?.isDefault ??
            (repo.kind === 'folder' && worktree.isMainWorktree && (!snapshot || !!project))
          return (
            <div
              key={rowKey}
              id={getWorktreeOptionId(rowKey)}
              role="option"
              aria-selected={active}
              aria-current={active ? 'page' : undefined}
              data-worktree-id={worktree.id}
              data-worktree-host-identity={rowKey}
              data-worktree-row-key={rowKey}
              data-worktree-section-key={sectionKey}
              className="mb-1 ml-2"
            >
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
              {project && workspace?.kind === 'physical' && (
                <ArbiterPhysicalWorkspaceSubRepos
                  executionHostId={executionHostId}
                  project={project}
                  workspace={workspace}
                  worktree={worktree}
                />
              )}
              {project && (
                <WorkspaceActivity
                  worktree={worktree}
                  executionHostId={executionHostId}
                  ambiguousIds={ambiguousIds}
                />
              )}
            </div>
          )
        })}
      {project && dialog === 'settings' && (
        <ArbiterProjectSettingsDialog
          project={project}
          executionHostId={executionHostId}
          onClose={close}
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

function WorkspaceActivity({
  worktree,
  executionHostId,
  ambiguousIds
}: Pick<Props, 'executionHostId' | 'ambiguousIds'> & { worktree: Worktree }): React.JSX.Element {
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

function VirtualWorkspaceCreator({
  project,
  executionHostId
}: {
  project: ArbiterAggregateProject
  executionHostId: ExecutionHostId
}): React.JSX.Element {
  const t = useTranslate()
  const newVirtual = t('arbiter.project.newVirtual', 'New virtual space')
  const id = useId()
  const [open, setOpen] = useState(false)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const field = useRequiredField(name)
  async function create(): Promise<void> {
    if (!field.validate()) {
      return
    }
    return runProjectAction(setCreating, async () => {
      const { repoId } = project
      const { worktree } = await arbiterWorkspaceClient.createVirtualWorkspace({
        executionHostId,
        repoId,
        name: name.trim()
      })
      emitArbiterWorkspacesChanged({ executionHostId, repoId, worktreeId: worktree.id })
      setOpen(false)
      setName('')
      await appStoreActions.fetchWorktrees(repoId, { executionHostId, forceFresh: true })
      await activateWorktreeFromSidebar(worktree.id, executionHostId)
    })
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              variant="ghost-inset"
              size="icon-xs"
              aria-label={newVirtual}
              disabled={creating}
            >
              <Layers />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {newVirtual}
        </TooltipContent>
      </Tooltip>
      <PopoverContent align="start">
        <form
          className="space-y-3"
          onSubmit={(event) => {
            event.preventDefault()
            void create()
          }}
        >
          <Label htmlFor={id}>{newVirtual}</Label>
          <Input
            id={id}
            value={name}
            placeholder={t('arbiter.project.spaceName', 'Space name')}
            disabled={creating}
            onChange={(event) => setName(event.target.value)}
            {...field.props}
          />
          {field.hint}
          <div className="flex items-center justify-end gap-2">
            {creating && <DelayedLoadingStatus label={t('arbiter.project.creating', 'Creating')} />}
            <Button type="submit" size="sm" disabled={creating}>
              {t('arbiter.project.create', 'Create')}
            </Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}
