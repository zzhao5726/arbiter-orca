import { Folder, LoaderCircle } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { COMBOBOX_FIELD_SHELL } from '@/components/new-workspace/type-ahead/type-ahead-combobox-styles'
import { Button } from '@/components/ui/button'
import { ButtonKeyHint } from '@/components/ui/ButtonKeyHint'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { useRequiredField } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'
import { useArbiterHostLabel } from '../store/use-arbiter-workspace-store'
import { cn } from '@/lib/class-names'
import { runWithFinally } from '@/lib/run-with-finally'
import { activateWorktreeFromSidebar } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { appStoreActions } from '@/store/actions'
import type { ArbiterAggregateProject, ExecutionHostId } from '../../../../shared/arbiter/types'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  arbiterWorkspaceClient,
  emitArbiterWorkspacesChanged
} from '../runtime/arbiter-workspace-client'

type Props = {
  executionHostId: ExecutionHostId
  repo: Repo
  project: ArbiterAggregateProject
  onClose: () => void
}

export function ArbiterVirtualWorkspaceDialog({
  executionHostId,
  repo,
  project,
  onClose
}: Props): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = useArbiterHostLabel(executionHostId)
  const inputId = useId()
  const nameInputRef = useRef<HTMLInputElement>(null)
  const [name, setName] = useState('')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const field = useRequiredField(name)
  const showHost = executionHostId !== 'local'

  async function submit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (creating || !field.validate()) {
      return
    }
    setCreating(true)
    setError('')
    await runWithFinally(
      async () => {
        try {
          const { repoId } = project
          const { worktree } = await arbiterWorkspaceClient.createVirtualWorkspace({
            executionHostId,
            repoId,
            name: name.trim()
          })
          emitArbiterWorkspacesChanged({ executionHostId, repoId, worktreeId: worktree.id })
          onClose()
          await appStoreActions.fetchWorktrees(repoId, { executionHostId, forceFresh: true })
          await activateWorktreeFromSidebar(worktree.id, executionHostId)
        } catch (cause) {
          setError(cause instanceof Error ? cause.message : String(cause))
        }
      },
      () => setCreating(false)
    )
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !creating) {
          onClose()
        }
      }}
    >
      <DialogContent
        className="flex max-h-[min(85vh,720px)] flex-col overflow-hidden sm:max-w-lg"
        phoneSheet
        busy={creating}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          nameInputRef.current?.focus({ preventScroll: true })
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('arbiter.project.newVirtual', 'New session group')}</DialogTitle>
          <DialogDescription>
            {t(
              'arbiter.project.newVirtualHint',
              'Create a session group under the aggregate root with its own terminals and agent sessions, without checking out subrepos.'
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-1 flex-col gap-1"
          onSubmit={(event) => void submit(event)}
        >
          <div className="min-h-0 space-y-4 pt-3">
            <div className="space-y-1">
              <div className={cn('grid gap-3', showHost && 'grid-cols-2')}>
                <div className="min-w-0 space-y-1">
                  <label className="block text-xs font-medium text-muted-foreground">
                    {t('arbiter.project.projectLabel', 'Project')}
                  </label>
                  <div
                    aria-disabled="true"
                    className={cn(
                      COMBOBOX_FIELD_SHELL,
                      'h-9 w-full cursor-default border-input bg-muted/40 text-sm text-foreground/90 opacity-90'
                    )}
                  >
                    <Folder className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1 truncate">{repo.displayName}</span>
                  </div>
                </div>
                {showHost ? (
                  <div className="min-w-0 space-y-1">
                    <label className="block text-xs font-medium text-muted-foreground">
                      {t('arbiter.project.hostLabel', 'Host')}
                    </label>
                    <div
                      aria-disabled="true"
                      className={cn(
                        COMBOBOX_FIELD_SHELL,
                        'h-9 w-full cursor-default border-input bg-muted/40 text-sm text-foreground/90 opacity-90'
                      )}
                    >
                      <span className="min-w-0 flex-1 truncate">{hostLabel}</span>
                    </div>
                  </div>
                ) : null}
              </div>
              <p className="truncate font-mono text-xs text-muted-foreground">{project.rootPath}</p>
            </div>
            <div className="space-y-1">
              <label htmlFor={inputId} className="block text-xs font-medium text-muted-foreground">
                {t('arbiter.project.spaceName', 'Group name')}
              </label>
              <Input
                ref={nameInputRef}
                id={inputId}
                variant="name"
                className="h-9"
                value={name}
                placeholder={t(
                  'arbiter.project.spaceNamePlaceholder',
                  'Enter a session group name'
                )}
                disabled={creating}
                onChange={(event) => {
                  setName(event.target.value)
                  if (error) {
                    setError('')
                  }
                }}
                {...field.props}
              />
              {field.hint}
            </div>
          </div>
          <div className="shrink-0 space-y-2 pt-2.5">
            {error ? <DialogError>{error}</DialogError> : null}
            <div className="flex items-center justify-end gap-2">
              <DialogCancel variant="ghost">{t('arbiter.picker.cancel', 'Cancel')}</DialogCancel>
              <Button
                type="submit"
                size="sm"
                disabled={creating}
                aria-label={creating ? t('arbiter.project.creating', 'Creating') : undefined}
              >
                {creating ? <LoaderCircle className="size-4 animate-spin" /> : null}
                {t('arbiter.project.create', 'Create')}
                <ButtonKeyHint />
              </Button>
            </div>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
