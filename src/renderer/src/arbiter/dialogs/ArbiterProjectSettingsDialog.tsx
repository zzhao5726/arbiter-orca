import { useState } from 'react'
import { DEFAULT_BRANCH_TEMPLATE } from '../../../../shared/arbiter/branch-template'
import { filterAndSortRepos } from '../../../../shared/arbiter/domain-group'
import type {
  ArbiterAggregateProject,
  ExecutionHostId,
  SpecHubConfig
} from '../../../../shared/arbiter/types'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  getRuntimePathBasename,
  isRuntimePathAbsolute
} from '../../../../shared/file-access/cross-platform-path'
import { RemoteFileBrowser } from '@/components/sidebar/host-path-browser/RemoteFileBrowser'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { DialogCancel, DialogError } from '@/components/ui/dialog-parts'
import { useFieldError, useSubmitAttempt } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { runWithFinally } from '@/lib/run-with-finally'
import { arbiterWorkspaceClient } from '../runtime/arbiter-workspace-client'
import {
  applyArbiterProjectSnapshot,
  useArbiterHostLabel
} from '../store/use-arbiter-workspace-store'
import { ArbiterSpecHubSettingsSection } from './ArbiterSpecHubSettingsSection'

type Props = {
  executionHostId: ExecutionHostId
  project: ArbiterAggregateProject
  onClose: () => void
  onRemoveProject?: () => void
}

function nonEmptyEntries(values: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(values).flatMap(([key, value]) => (value.trim() ? [[key, value.trim()]] : []))
  )
}

export function ArbiterProjectSettingsDialog({
  executionHostId,
  project,
  onClose,
  onRemoveProject
}: Props): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = useArbiterHostLabel(executionHostId)
  const slugPlaceholder = t('arbiter.config.slug', 'feature-{slug}-{change_id}')
  const [mode, setMode] = useState<SpecHubConfig['mode'] | 'off'>(project.specHub?.mode ?? 'off')
  const [path, setPath] = useState(project.specHub?.path ?? '')
  const [repoName, setRepoName] = useState(
    project.specHub?.repoName || getRuntimePathBasename(project.specHub?.path ?? '')
  )
  const [pickingPath, setPickingPath] = useState(false)
  const [browsingRemotePath, setBrowsingRemotePath] = useState(false)
  const [codeTemplate, setCodeTemplate] = useState(project.branchNaming.codeRepoTemplate)
  const [specTemplate, setSpecTemplate] = useState(project.branchNaming.specHubTemplate)
  const [templates, setTemplates] = useState(project.branchNaming.repoOverrides)
  const [bases, setBases] = useState(project.repoBaseBranches)
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const host = parseExecutionHostId(executionHostId)
  const runtimeEnvironmentId = host?.kind === 'runtime' ? host.environmentId : null
  const invalidPath = mode !== 'off' && !isRuntimePathAbsolute(path.trim())
  const [attempted, setAttempted] = useSubmitAttempt(invalidPath)
  const hubPath = useFieldError(
    attempted &&
      invalidPath &&
      t('arbiter.config.pathError', 'Choose the SpecHub directory on the host.')
  )
  const hubKey = mode === 'branch_pr' ? repoName.trim() || getRuntimePathBasename(path.trim()) : ''
  const keys = new Set(
    filterAndSortRepos(project.discoveredRepos, query).map((repo) => repo.relPath)
  )
  for (const key of [...Object.keys(templates), ...Object.keys(bases), hubKey]) {
    if (key && key.toLowerCase().includes(query.trim().toLowerCase())) {
      keys.add(key)
    }
  }

  function applyPickedPath(picked: string): void {
    const trimmed = picked.trim()
    if (!trimmed) {
      return
    }
    if (trimmed !== path.trim() || !repoName.trim()) {
      setRepoName(getRuntimePathBasename(trimmed))
    }
    setPath(trimmed)
  }

  async function pickSpecHubPath(): Promise<void> {
    if (runtimeEnvironmentId) {
      setBrowsingRemotePath(true)
      return
    }
    setPickingPath(true)
    await runWithFinally(
      async () => {
        const picked = await window.api.shell.pickDirectory({ defaultPath: project.rootPath })
        if (picked) {
          applyPickedPath(picked)
        }
      },
      () => setPickingPath(false)
    )
  }

  async function save(): Promise<void> {
    if (invalidPath) {
      setAttempted(true)
      return
    }
    setBusy(true)
    setError('')
    try {
      const updated = await arbiterWorkspaceClient.updateProjectConfig({
        executionHostId,
        repoId: project.repoId,
        specHub:
          mode === 'off'
            ? null
            : {
                mode,
                path: path.trim(),
                repoName: repoName.trim() || undefined
              },
        branchNaming: {
          codeRepoTemplate: codeTemplate.trim() || DEFAULT_BRANCH_TEMPLATE,
          specHubTemplate: specTemplate.trim() || DEFAULT_BRANCH_TEMPLATE,
          repoOverrides: nonEmptyEntries(templates)
        },
        repoBaseBranches: nonEmptyEntries(bases)
      })
      applyArbiterProjectSnapshot(executionHostId, updated)
      onClose()
    } catch (reason) {
      setError(String(reason))
      setBusy(false)
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) {
          if (browsingRemotePath) {
            setBrowsingRemotePath(false)
            return
          }
          onClose()
        }
      }}
    >
      <DialogContent size="list" surface="security" busy={busy} scrollable phoneSheet>
        {browsingRemotePath && runtimeEnvironmentId ? (
          <>
            <DialogHeader>
              <DialogTitle>
                {t('arbiter.config.pickPathTitle', 'Choose requirements repository folder')}
              </DialogTitle>
              <DialogDescription>
                {t(
                  'arbiter.config.pickPathHint',
                  'Navigate to a directory on the host and click Select folder.'
                )}
              </DialogDescription>
            </DialogHeader>
            <RemoteFileBrowser
              key={runtimeEnvironmentId}
              runtimeEnvironmentId={runtimeEnvironmentId}
              initialPath={project.rootPath}
              onSelect={(selectedPath) => {
                applyPickedPath(selectedPath)
                setBrowsingRemotePath(false)
              }}
              onCancel={() => setBrowsingRemotePath(false)}
            />
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>
                {t('arbiter.config.title', 'Aggregate root project settings')}
              </DialogTitle>
              <DialogDescription className="break-all">
                <span className="font-mono text-xs">
                  {t('arbiter.config.location', '{{host}} · {{path}}', {
                    host: hostLabel,
                    path: project.rootPath
                  })}
                </span>
              </DialogDescription>
            </DialogHeader>
            <form
              className="space-y-3"
              onSubmit={(event) => {
                event.preventDefault()
                void save()
              }}
            >
              <fieldset className="min-w-0 space-y-3" disabled={busy}>
                <ArbiterSpecHubSettingsSection
                  mode={mode}
                  path={path}
                  repoName={repoName}
                  pickingPath={pickingPath}
                  hubPathError={hubPath}
                  onModeChange={setMode}
                  onPickPath={() => void pickSpecHubPath()}
                  onRepoNameChange={setRepoName}
                />
                <div className="grid grid-cols-2 gap-2">
                  <Label variant="dialog-field" className="flex-col items-start">
                    {t('arbiter.config.codeTemplate', 'Code repository branch template')}
                    <Input
                      value={codeTemplate}
                      placeholder={slugPlaceholder}
                      onChange={(event) => setCodeTemplate(event.target.value)}
                    />
                  </Label>
                  <Label variant="dialog-field" className="flex-col items-start">
                    {t('arbiter.config.hubTemplate', 'SpecHub branch template')}
                    <Input
                      value={specTemplate}
                      placeholder={slugPlaceholder}
                      onChange={(event) => setSpecTemplate(event.target.value)}
                    />
                  </Label>
                </div>
                <p className="text-xs text-muted-foreground">
                  {t(
                    'arbiter.config.variables',
                    'Available variables: {slug} for the change slug, {change_id} for the change ID, and {repo} for the repository name.'
                  )}
                </p>
                <div className="space-y-2">
                  <Label htmlFor="arbiter-override-query">
                    {t('arbiter.config.overrides', 'Per-repository settings')}
                  </Label>
                  <p className="text-xs text-muted-foreground">
                    {t(
                      'arbiter.config.defaults',
                      'Relative paths take precedence over repository names. Leave fields blank to use the project template or the repository’s default branch.'
                    )}
                  </p>
                  <Input
                    id="arbiter-override-query"
                    type="search"
                    placeholder={t(
                      'arbiter.config.search',
                      'Search repositories, paths, or business domains'
                    )}
                    value={query}
                    onChange={(event) => setQuery(event.target.value)}
                  />
                  <div className="scrollbar-sleek max-h-56 space-y-2 overflow-y-auto p-1">
                    {!keys.size && (
                      <p className="text-sm text-muted-foreground">
                        {t('arbiter.config.empty', 'No matching repositories')}
                      </p>
                    )}
                    {Array.from(keys, (key) => (
                      <div key={key} className="space-y-1">
                        <p className="font-mono text-xs break-all">{key}</p>
                        <div className="grid grid-cols-2 gap-2">
                          <Input
                            variant="code"
                            aria-label={t(
                              'arbiter.config.repoTemplate',
                              'Branch template for {{repo}}',
                              { repo: key }
                            )}
                            placeholder={t('arbiter.config.template', 'Branch template')}
                            value={Object.hasOwn(templates, key) ? templates[key] : ''}
                            onChange={(event) =>
                              setTemplates({ ...templates, [key]: event.target.value })
                            }
                          />
                          <Input
                            variant="code"
                            aria-label={t('arbiter.config.repoBase', 'Base branch for {{repo}}', {
                              repo: key
                            })}
                            placeholder={t('arbiter.config.base', 'Base branch')}
                            value={Object.hasOwn(bases, key) ? bases[key] : ''}
                            onChange={(event) => setBases({ ...bases, [key]: event.target.value })}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </fieldset>
              {error && <DialogError>{error}</DialogError>}
              <DialogFooter
                start={
                  busy ? (
                    <DelayedLoadingStatus label={t('arbiter.config.saving', 'Saving…')} />
                  ) : onRemoveProject ? (
                    <Button
                      type="button"
                      variant="ghost-destructive"
                      onClick={() => {
                        onClose()
                        onRemoveProject()
                      }}
                    >
                      {t('arbiter.project.remove', 'Remove project')}
                    </Button>
                  ) : undefined
                }
              >
                <DialogCancel variant="ghost">{t('arbiter.config.cancel', 'Cancel')}</DialogCancel>
                <Button type="submit" disabled={busy}>
                  {t('arbiter.config.save', 'Save settings')}
                </Button>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
