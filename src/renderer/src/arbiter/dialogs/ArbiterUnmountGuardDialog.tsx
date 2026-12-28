import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import type { ExecutionHostId, UnmountPrecheckResult } from '../../../../shared/arbiter/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError, DialogWarning } from '@/components/ui/dialog-parts'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { arbiterWorkspaceClient as client } from '../runtime/arbiter-workspace-client'
import { useArbiterWorkspaceStore, useArbiterHostLabel } from '../store/use-arbiter-workspace-store'

type Target = {
  executionHostId: ExecutionHostId
  worktreeId: string
  memberCheckoutPath?: string
}

type Request = { target: Target; finish: (removed: boolean) => void }
let showGuard: ((request: Request) => void) | undefined

export function openArbiterUnmountGuard(target: Target): Promise<boolean> {
  const show = showGuard
  if (!show) {
    return Promise.resolve(false)
  }
  return new Promise((finish) => show({ target, finish }))
}

type GuardRequest = Request & { sequence: number }

function registerGuard(setRequest: (request: GuardRequest | undefined) => void): () => void {
  let sequence = 0
  let active: Request | undefined
  showGuard = (next) => {
    if (active) {
      next.finish(false)
      return
    }
    active = next
    setRequest({
      sequence: ++sequence,
      target: next.target,
      finish(removed) {
        active = undefined
        setRequest(undefined)
        next.finish(removed)
      }
    })
  }
  return () => {
    showGuard = undefined
    active?.finish(false)
  }
}

export function ArbiterUnmountGuardDialogHost(): React.JSX.Element | null {
  const [request, setRequest] = useState<GuardRequest>()
  useEffect(() => registerGuard(setRequest), [])
  return request ? <ArbiterUnmountGuardDialog key={request.sequence} {...request} /> : null
}

function Files({ label, files }: { label: string; files: string[] }): React.JSX.Element | null {
  const t = useTranslate()
  return files.length ? (
    <div>
      <p className="text-destructive">
        {t('arbiter.guard.fileCount', '{{label}} ({{count}})', { label, count: files.length })}
      </p>
      <ul className="font-mono text-xs whitespace-pre-wrap">
        {files.map((file) => (
          <li key={file}>{file}</li>
        ))}
      </ul>
    </div>
  ) : null
}

function ArbiterUnmountGuardDialog({ target, finish }: Request): React.JSX.Element {
  const { executionHostId, worktreeId, memberCheckoutPath } = target
  const workspace = useArbiterWorkspaceStore(executionHostId)?.workspaces[worktreeId]
  const container = memberCheckoutPath === undefined
  const t = useTranslate()
  const hostLabel = useArbiterHostLabel(executionHostId)
  const action = container
    ? t('arbiter.guard.delete', 'Delete container')
    : t('arbiter.guard.detach', 'Detach sub-repository')
  const [check, setCheck] = useState<UnmountPrecheckResult>()
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)
  const [stale, setStale] = useState(false)
  const [confirmed, setConfirmed] = useState(false)
  const [keepBranches, setKeepBranches] = useState(false)
  const [busy, setBusy] = useState(false)
  const protectedHub = !container && check?.isSpecHub
  const needsConsent = check && (!check.allowed || stale)

  useEffect(() => {
    let current = true
    const params = { executionHostId, worktreeId }
    const result =
      memberCheckoutPath === undefined
        ? client.precheckRemoveContainer(params)
        : client.precheckDetachSubRepo({ ...params, memberCheckoutPath })
    void result.then(
      (value) => {
        if (current) {
          setCheck(value)
        }
      },
      (reason: unknown) => {
        if (current) {
          setError(String(reason))
        }
      }
    )
    return () => {
      current = false
    }
  }, [executionHostId, worktreeId, memberCheckoutPath, revision])

  async function remove(precheck: UnmountPrecheckResult): Promise<void> {
    const params = {
      executionHostId,
      worktreeId,
      precheckDigest: precheck.precheckDigest,
      force: !precheck.allowed && confirmed,
      ...(keepBranches && { deleteBranch: false })
    }
    try {
      const result =
        memberCheckoutPath === undefined
          ? await client.removePhysicalContainer(params)
          : await client.detachSubRepo({ ...params, memberCheckoutPath })
      if ('error' in result) {
        setCheck(result.precheck)
        setStale(true)
        setConfirmed(false)
        return
      }
      if ('removed' in result && !result.removed) {
        setError(
          t('arbiter.guard.notDeleted', 'The container was not deleted. Run the precheck again.')
        )
        return
      }
      if ('pendingEmptyCleanup' in result && result.pendingEmptyCleanup) {
        toast.info(
          t(
            'arbiter.guard.pending',
            'Sub-repository detached. Cleanup of the empty container is pending.'
          )
        )
      }
      if (result.keptBranches.length) {
        toast.info(t('arbiter.guard.kept', 'Branches kept'), {
          description: result.keptBranches.join(t('arbiter.guard.separator', ', '))
        })
      }
      finish(true)
    } catch (reason) {
      const message = String(reason)
      if (message.includes('precheck_stale')) {
        setCheck(undefined)
        setStale(true)
        setConfirmed(false)
        setRevision((value) => value + 1)
      } else {
        setError(message)
      }
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          finish(false)
        }
      }}
    >
      <DialogContent
        size="list"
        surface="security"
        initialFocus="cancel"
        busy={busy}
        scrollable
        phoneSheet
      >
        <DialogHeader>
          <DialogTitle className="break-all">
            {container && workspace?.containerName
              ? t('arbiter.guard.title', 'Delete container: {{name}}', {
                  name: workspace.containerName
                })
              : action}
          </DialogTitle>
          <DialogDescription className="break-all">
            {container
              ? t(
                  'arbiter.guard.deleteHint',
                  'This will close the container terminals and agent sessions and remove all sub-repositories and the container directory.'
                )
              : t(
                  'arbiter.guard.detachHint',
                  'This will remove the working directory of this sub-repository. Detaching the last sub-repository will clean up the empty container.'
                )}
            <span className="block font-mono text-xs">
              {hostLabel} · {memberCheckoutPath ?? worktreeId}
            </span>
          </DialogDescription>
        </DialogHeader>
        {stale && (
          <DialogWarning role="alert">
            {check
              ? t(
                  'arbiter.guard.refreshed',
                  'The state changed after the precheck (precheck_stale). Review the updated details again.'
                )
              : t(
                  'arbiter.guard.stale',
                  'The state changed after the precheck (precheck_stale). Wait for the new precheck results.'
                )}
          </DialogWarning>
        )}
        {check && (
          <>
            {protectedHub && (
              <DialogError>
                {t(
                  'arbiter.guard.protected',
                  'The requirements hub cannot be detached separately, even by force.'
                )}
              </DialogError>
            )}
            {check.blockedReason && (
              <DialogError>
                {t('arbiter.guard.blocked', 'Blocked by precheck: {{reason}}', {
                  reason: check.blockedReason
                })}
              </DialogError>
            )}
            <div
              key={check.precheckDigest}
              className="scrollbar-sleek max-h-[40dvh] space-y-3 overflow-y-auto text-sm break-all select-text"
            >
              {check.items.map((item) => (
                <section key={item.checkoutPath} className="space-y-1 border-b pb-2">
                  <h3 className="font-medium">{item.memberId}</h3>
                  <p className="font-mono text-xs text-muted-foreground">{item.checkoutPath}</p>
                  <Files
                    label={t('arbiter.guard.dirty', 'Uncommitted changes')}
                    files={item.dirtyFiles}
                  />
                  <Files
                    label={t('arbiter.guard.untracked', 'Untracked files')}
                    files={item.untrackedFiles}
                  />
                  <Files
                    label={t('arbiter.guard.leftovers', 'Leftover files')}
                    files={item.leftoverFiles}
                  />
                  {item.unpushedCheckStatus === 'base_ref_missing' ? (
                    <DialogError>
                      {t(
                        'arbiter.guard.missingBase',
                        'base_ref_missing: The comparison base is missing, so the number of unpushed commits is unknown. Check the commit history first.'
                      )}
                    </DialogError>
                  ) : (
                    <>
                      <p className={item.unpushedCommits ? 'text-destructive' : undefined}>
                        {t('arbiter.guard.unpushed', 'Unpushed commits: {{count}}', {
                          count: item.unpushedCommits
                        })}
                      </p>
                      <p className="text-xs text-muted-foreground">
                        {item.unpushedBasisKind === 'upstream'
                          ? t('arbiter.guard.upstream', 'Upstream:')
                          : t('arbiter.guard.base', 'No upstream, comparison base:')}{' '}
                        <span className="font-mono">
                          {item.unpushedBasisKind} {item.unpushedBasisRef} {item.unpushedBasisOid}
                        </span>
                      </p>
                    </>
                  )}
                </section>
              ))}
              <Files
                label={t('arbiter.guard.rootFiles', 'Leftover files in the container root')}
                files={check.leftoverFiles}
              />
            </div>
            {!protectedHub && (
              <>
                <Label>
                  <Checkbox
                    disabled={busy}
                    checked={keepBranches}
                    onCheckedChange={(value) => {
                      setKeepBranches(value === true)
                      setConfirmed(false)
                    }}
                  />
                  {t(
                    'arbiter.guard.keep',
                    'Keep local branches (otherwise, eligible branches are removed according to workspace settings)'
                  )}
                </Label>
                {!check.allowed && (
                  <DialogWarning>
                    {t(
                      'arbiter.guard.risk',
                      'Forcing this action may permanently erase local changes, untracked files and leftover files, and may delete branches with unpushed commits. Back up your work first.'
                    )}
                  </DialogWarning>
                )}
                {needsConsent && (
                  <Label>
                    <Checkbox
                      disabled={busy}
                      checked={confirmed}
                      onCheckedChange={(value) => setConfirmed(value === true)}
                    />
                    {check.allowed
                      ? t('arbiter.guard.reviewed', 'I have reviewed the latest details again')
                      : t(
                          'arbiter.guard.accept',
                          'I have reviewed the latest details and accept the risk of data loss'
                        )}
                  </Label>
                )}
              </>
            )}
          </>
        )}
        {error && (
          <DialogError
            onRetry={() => {
              setError('')
              setCheck(undefined)
              setConfirmed(false)
              setRevision((value) => value + 1)
            }}
            retryLabel={t('arbiter.guard.retry', 'Run precheck again')}
          >
            {error}
          </DialogError>
        )}
        <DialogFooter
          start={
            !error &&
            (!check || busy) && (
              <DelayedLoadingStatus
                label={
                  !busy
                    ? t('arbiter.guard.checking', 'Running precheck…')
                    : container
                      ? t('arbiter.guard.deleting', 'Deleting container…')
                      : t('arbiter.guard.detaching', 'Detaching sub-repository…')
                }
              />
            )
          }
        >
          <DialogCancel variant="ghost">{t('arbiter.guard.cancel', 'Cancel')}</DialogCancel>
          {check && !protectedHub && (
            <Button
              variant="destructive"
              disabled={busy || !!error || (needsConsent && !confirmed)}
              onClick={() => {
                setBusy(true)
                void remove(check).finally(() => setBusy(false))
              }}
            >
              {check.allowed
                ? action
                : container
                  ? t('arbiter.guard.forceDelete', 'Force delete container')
                  : t('arbiter.guard.forceDetach', 'Force detach sub-repository')}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
