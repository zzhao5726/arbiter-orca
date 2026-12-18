import { FolderPlus, Layers, Plus, RefreshCw, Settings, Terminal } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import WorktreeCardAgents from '@/components/sidebar/workspace-card/activity/WorktreeCardAgents'
import WorktreeCard from '@/components/sidebar/workspace-card/surface/WorktreeCard'
import { openHeaderCreateComposer } from '@/components/sidebar/worktree-list/rows/header-create-workspace-target'
import { getWorktreeOptionId } from '@/components/sidebar/worktree-list/rows/option-dom'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { isUnifiedTabOwnedByWorktree } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import { appStoreActions } from '@/store/actions'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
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
import { ArbiterPhysicalWorkspaceSubRepos } from './ArbiterPhysicalWorkspaceSubRepos'
import { ArbiterProjectHeaderRow, type ArbiterProjectHeaderAction } from './ArbiterProjectHeaderRow'

type Props = {
  sectionKey: string
  executionHostId: ExecutionHostId
  repo: Repo
  rows: WorktreeRow[]
  collapsed: boolean
  canReorder: boolean
  isDragging: boolean
  dropPosition: 'before' | 'after' | null
  onDragStartProject: (key: string) => void
  onDragOverProject: (key: string, position: 'before' | 'after') => void
  onDropProject: (key: string, position: 'before' | 'after') => void
  onDragEndProject: () => void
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
  sectionKey,
  executionHostId,
  repo,
  rows,
  collapsed,
  canReorder,
  isDragging,
  dropPosition,
  onDragStartProject,
  onDragOverProject,
  onDropProject,
  onDragEndProject,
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
          label: t('arbiter.project.newVirtual', 'New virtual space'),
          icon: Layers,
          open: () => setDialog('virtual'),
          disabled: refreshing
        },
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

  return (
    <div role="group" aria-label={repo.displayName}>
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
