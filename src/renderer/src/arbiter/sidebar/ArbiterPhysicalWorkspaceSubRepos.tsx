import { ChevronDown, ChevronRight, Minus, Plus, Star } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { taskFolderReviewSession } from '@/components/right-sidebar/source-control/panel/task-folder-review-session'
import { useTaskFolderSourceControlRoute } from '@/components/right-sidebar/source-control/panel/use-task-folder-source-control-route'
import WorktreeContextMenu from '@/components/sidebar/workspace-actions/context-menu/WorktreeContextMenu'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { appStoreActions } from '@/store/actions'
import { resolveEffectivePrimaryRepo } from '../../../../shared/arbiter/primary-repo'
import type {
  ArbiterAggregateProject,
  ArbiterWorkspaceExt,
  ExecutionHostId
} from '../../../../shared/arbiter/types'
import type { Worktree } from '../../../../shared/worktree/types'
import { ArbiterRepoPickerDialog } from '../dialogs/ArbiterRepoPickerDialog'
import { openArbiterUnmountGuard } from '../dialogs/ArbiterUnmountGuardDialog'
import { arbiterWorkspaceClient as client } from '../runtime/arbiter-workspace-client'

type Props = {
  executionHostId: ExecutionHostId
  project: ArbiterAggregateProject
  worktree: Worktree
  workspace: ArbiterWorkspaceExt
}

export function ArbiterPhysicalWorkspaceSubRepos({
  executionHostId,
  project,
  worktree,
  workspace
}: Props): React.JSX.Element {
  const t = useTranslate()
  const mountLabel = t('arbiter.project.mount', 'Mount subrepos')
  const [expanded, setExpanded] = useState(false)
  const [picking, setPicking] = useState(false)
  const [settingPrimary, setSettingPrimary] = useState<string | null>(null)
  const route = useTaskFolderSourceControlRoute({
    worktreeId: worktree.id,
    hostId: executionHostId
  })
  const members = worktree.taskFolderMembers ?? []
  const folderId = worktree.taskFolderId ?? worktree.taskFolderRoot
  const effectivePrimaryId = resolveEffectivePrimaryRepo(
    members,
    workspace.subRepoMeta,
    workspace.primaryRepo
  )?.memberId

  async function handleSetPrimary(memberId: string): Promise<void> {
    setSettingPrimary(memberId)
    try {
      await client.setPrimaryRepo({ executionHostId, worktreeId: worktree.id, memberId })
    } catch (error) {
      toast.error(String(error))
    } finally {
      setSettingPrimary(null)
    }
  }

  function openMember(checkoutPath: string): void {
    if (!route || !folderId) {
      return
    }
    const activated = activateAndRevealWorktree(worktree.id, {
      executionHostId,
      navigationIntent: 'user-open',
      revealInSidebar: false
    })
    if (activated === false) {
      return
    }
    taskFolderReviewSession(route, folderId).setState({ scope: checkoutPath })
    appStoreActions.setRightSidebarTab('source-control')
    appStoreActions.setRightSidebarOpen(true)
  }

  return (
    <div className="ml-3 border-l border-sidebar-border pl-1">
      <WorktreeContextMenu worktree={worktree}>
        <div className="flex items-center text-muted-foreground">
          <Button
            variant="ghost-inset"
            size="xs"
            className="min-w-0 flex-1 justify-start"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? <ChevronDown /> : <ChevronRight />}
            {t('arbiter.project.mounted', 'Mounted subrepos ({{count}})', {
              count: members.length
            })}
          </Button>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost-inset"
                size="icon-xs"
                aria-label={mountLabel}
                onClick={() => setPicking(true)}
              >
                <Plus />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {mountLabel}
            </TooltipContent>
          </Tooltip>
        </div>
      </WorktreeContextMenu>
      {expanded &&
        members.map((member) => {
          const specHub = workspace.subRepoMeta[member.memberId]?.isSpecHub
          const isPrimary = !specHub && member.memberId === effectivePrimaryId
          const setPrimaryLabel = t('arbiter.project.setPrimaryRepo', 'Set {{repo}} as primary', {
            repo: member.memberId
          })
          const label = t('arbiter.project.unmount', 'Unmount {{repo}}', { repo: member.memberId })
          return (
            <div key={member.memberId} className="flex items-center pl-3">
              <Button
                size="xs"
                variant="ghost-inset"
                className="min-w-0 flex-1 justify-start"
                disabled={!route || !folderId}
                onClick={() => openMember(member.checkoutPath)}
              >
                <span className="truncate font-mono">{member.memberId}</span>
                {member.branch && (
                  <span className="truncate font-mono text-muted-foreground">{member.branch}</span>
                )}
                {specHub && (
                  <span className="text-muted-foreground">
                    {t('arbiter.project.specHub', 'SpecHub')}
                  </span>
                )}
                {isPrimary && (
                  <span className="shrink-0 text-muted-foreground">
                    {t('arbiter.project.primaryRepo', 'Primary')}
                  </span>
                )}
              </Button>
              {!specHub && !isPrimary && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="icon-xs"
                      variant="ghost-inset"
                      disabled={settingPrimary !== null}
                      aria-label={setPrimaryLabel}
                      onClick={() => void handleSetPrimary(member.memberId)}
                    >
                      <Star />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    {setPrimaryLabel}
                  </TooltipContent>
                </Tooltip>
              )}
              {!specHub && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="icon-xs"
                      variant="ghost-inset"
                      aria-label={label}
                      onClick={() => {
                        void openArbiterUnmountGuard({
                          executionHostId,
                          worktreeId: worktree.id,
                          memberCheckoutPath: member.checkoutPath
                        }).catch((error) => toast.error(String(error)))
                      }}
                    >
                      <Minus />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top" sideOffset={4}>
                    {label}
                  </TooltipContent>
                </Tooltip>
              )}
            </div>
          )
        })}
      {picking && (
        <ArbiterRepoPickerDialog
          executionHostId={executionHostId}
          project={project}
          worktree={worktree}
          onClose={() => setPicking(false)}
        />
      )}
    </div>
  )
}
