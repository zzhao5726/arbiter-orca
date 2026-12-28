import { FolderGit2, Minus, Plus, Star } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import {
  selectTaskFolderSourceControlRepo,
  taskFolderSourceControlKey
} from '@/components/right-sidebar/source-control/panel/task-folder-selected-repo'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { runWithFinally } from '@/lib/run-with-finally'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { appStoreActions } from '@/store/actions'
import { useRepoById } from '@/store/repos/use-repository-catalog'
import { resolveEffectivePrimaryRepo } from '../../../../shared/arbiter/primary-repo'
import type {
  ArbiterAggregateProject,
  ArbiterWorkspaceExt,
  ExecutionHostId
} from '../../../../shared/arbiter/types'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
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
  const [popoverOpen, setPopoverOpen] = useState(false)
  const [picking, setPicking] = useState(false)
  const [settingPrimary, setSettingPrimary] = useState<string | null>(null)
  const activeRepo = useRepoById(worktree.repoId)
  const members = worktree.taskFolderMembers ?? []
  const folderId = worktree.taskFolderId ?? worktree.taskFolderRoot
  const effectivePrimaryId = resolveEffectivePrimaryRepo(
    members,
    workspace.subRepoMeta,
    workspace.primaryRepo
  )?.memberId

  async function handleSetPrimary(memberId: string): Promise<void> {
    setSettingPrimary(memberId)
    await runWithFinally(
      async () => {
        try {
          await client.setPrimaryRepo({ executionHostId, worktreeId: worktree.id, memberId })
        } catch (error) {
          toast.error(String(error))
        }
      },
      () => setSettingPrimary(null)
    )
  }

  function openMember(checkoutPath: string): void {
    if (!folderId) {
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
    selectTaskFolderSourceControlRepo(
      taskFolderSourceControlKey(
        worktree,
        activeRepo ? getRepoExecutionHostId(activeRepo) : executionHostId
      ),
      checkoutPath
    )
    appStoreActions.setRightSidebarTab('source-control')
    appStoreActions.setRightSidebarOpen(true)
    setPopoverOpen(false)
  }

  return (
    <>
      <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
        <PopoverTrigger asChild>
          <button
            type="button"
            draggable={false}
            data-arbiter-row-control=""
            className="inline-flex h-[18px] shrink-0 cursor-pointer items-center gap-1 rounded bg-worktree-sidebar-foreground/[0.06] px-1.5 text-3xs font-medium leading-none text-muted-foreground tabular-nums transition-colors hover:bg-worktree-sidebar-foreground/[0.11] hover:text-worktree-sidebar-foreground data-[state=open]:bg-worktree-sidebar-foreground/12 data-[state=open]:text-worktree-sidebar-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-worktree-sidebar-ring"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onKeyDown={(event) => {
              if (event.key === 'Enter' || event.key === ' ') {
                event.stopPropagation()
              }
            }}
          >
            <FolderGit2 className="size-2.5 shrink-0" aria-hidden="true" />
            <span>
              {members.length === 1
                ? t('arbiter.project.mountedChipSingle', '1 repo')
                : t('arbiter.project.mountedChip', '{{count}} repos', {
                    count: members.length
                  })}
            </span>
          </button>
        </PopoverTrigger>
        <PopoverContent
          side="right"
          align="start"
          sideOffset={8}
          tone="panel"
          wheelScroll
          className="w-72"
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
          onDoubleClick={(event) => event.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-xs font-medium text-foreground">
                {t('arbiter.project.mounted', 'Mounted subrepos')}
              </span>
              <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
                {members.length}
              </span>
            </div>
            <Button
              type="button"
              variant="ghost-inset"
              size="xs"
              onClick={() => {
                setPopoverOpen(false)
                setPicking(true)
              }}
            >
              <Plus />
              <span>{mountLabel}</span>
            </Button>
          </div>
          <div className="scrollbar-sleek max-h-64 space-y-0.5 overflow-y-auto p-1.5">
            {members.length === 0 ? (
              <div className="py-3 text-center text-xs text-muted-foreground">
                {t('arbiter.project.mountedEmpty', 'No mounted subrepos')}
              </div>
            ) : (
              members.map((member) => {
                const specHub = workspace.subRepoMeta[member.memberId]?.isSpecHub
                const isPrimary = !specHub && member.memberId === effectivePrimaryId
                const setPrimaryLabel = t(
                  'arbiter.project.setPrimaryRepo',
                  'Set {{repo}} as primary',
                  { repo: member.memberId }
                )
                const label = t('arbiter.project.unmount', 'Unmount {{repo}}', {
                  repo: member.memberId
                })
                return (
                  <div
                    key={member.memberId}
                    className="flex items-center gap-1 rounded-md px-1.5 py-1 hover:bg-accent/60"
                  >
                    <button
                      type="button"
                      disabled={!folderId}
                      className="min-w-0 flex-1 cursor-pointer text-left disabled:cursor-default disabled:opacity-60"
                      onClick={() => openMember(member.checkoutPath)}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span className="truncate font-mono text-xs text-foreground">
                          {member.memberId}
                        </span>
                        {specHub && (
                          <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-3xs leading-none text-muted-foreground">
                            {t('arbiter.project.specHub', 'SpecHub')}
                          </span>
                        )}
                        {isPrimary && (
                          <span className="shrink-0 rounded bg-muted px-1 py-0.5 text-3xs leading-none text-muted-foreground">
                            {t('arbiter.project.primaryRepo', 'Primary')}
                          </span>
                        )}
                      </span>
                      {member.branch && (
                        <span className="mt-0.5 block truncate font-mono text-2xs text-muted-foreground">
                          {member.branch}
                        </span>
                      )}
                    </button>
                    <div className="flex shrink-0 items-center gap-0.5">
                      {!specHub && !isPrimary && (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              type="button"
                              size="icon-xs"
                              variant="ghost-muted-inset"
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
                              type="button"
                              size="icon-xs"
                              variant="ghost-muted-destructive"
                              aria-label={label}
                              onClick={() => {
                                setPopoverOpen(false)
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
                  </div>
                )
              })
            )}
          </div>
        </PopoverContent>
      </Popover>
      {picking && (
        <ArbiterRepoPickerDialog
          executionHostId={executionHostId}
          project={project}
          worktree={worktree}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  )
}
