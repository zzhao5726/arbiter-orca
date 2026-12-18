import { useEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { toast } from 'sonner'
import { filterAndSortRepos } from '../../../../shared/arbiter/domain-group'
import { branchConflicts } from '../../../../shared/arbiter/ipc-contract'
import type {
  ArbiterAggregateProject,
  DiscoveredSourceRepo,
  ExecutionHostId
} from '../../../../shared/arbiter/types'
import {
  getRuntimePathBasename,
  normalizeRuntimePathForComparison
} from '../../../../shared/file-access/cross-platform-path'
import { stripWin32LongPathPrefix } from '../../../../shared/file-access/windows-path-access'
import type { Worktree } from '../../../../shared/worktree/types'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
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
import { useRequiredField } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { arbiterWorkspaceClient as client } from '../runtime/arbiter-workspace-client'
import { useArbiterWorkspaceStore } from '../store/use-arbiter-workspace-store'
import { selectedOverrides, useArbiterBranchPreview } from './use-arbiter-branch-preview'

type Props = {
  executionHostId: ExecutionHostId
  project: ArbiterAggregateProject
  worktree?: Worktree
  onClose: () => void
}

function comparablePath(path: string): string {
  return normalizeRuntimePathForComparison(stripWin32LongPathPrefix(path))
}

export function ArbiterRepoPickerDialog(props: Props): React.JSX.Element {
  const { executionHostId, project, worktree, onClose } = props
  const t = useTranslate()
  const attach = t('arbiter.picker.attach', 'Attach subrepos')
  const attached = t('arbiter.picker.attached', 'Attached')
  const snapshot = useArbiterWorkspaceStore(executionHostId)
  const ext = worktree && snapshot?.workspaces[worktree.id]
  const [name, setName] = useState('')
  const [slug, setSlug] = useState('')
  const [id, setId] = useState('')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<DiscoveredSourceRepo[]>([])
  const [selectedHub, setSelectedHub] = useState<string>()
  const [branches, setBranches] = useState<Record<string, string>>({})
  const [bases, setBases] = useState<Record<string, string>>({})
  const [conflicts, setConflicts] = useState(new Map<string, string>())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const firstConflict = useRef<HTMLInputElement>(null)
  const requiredName = useRequiredField(name)
  const containerName = worktree
    ? (ext?.containerName ?? getRuntimePathBasename(worktree.taskFolderRoot ?? worktree.path))
    : name
  const changeSlug = worktree ? ext?.changeSlug : slug.trim() || undefined
  const changeId = worktree ? ext?.changeId : id.trim() || undefined
  const hub = project.specHub
  const hubPath = hub && comparablePath(hub.path)
  const members = worktree?.taskFolderMembers ?? []
  const mounted = new Set([
    ...members.map((member) => member.memberId),
    ...Object.keys(ext?.subRepoMeta ?? {})
  ])
  const hubMounted =
    Object.values(ext?.subRepoMeta ?? {}).some((meta) => meta.isSpecHub) ||
    members.some((member) => comparablePath(member.sourcePath) === hubPath)
  const hubKey =
    hub?.mode === 'branch_pr' && !hubMounted ? JSON.stringify([hubPath, hub.repoName]) : undefined
  const includeSpecHub = !!selectedHub && selectedHub === hubKey
  const sources = new Map(project.discoveredRepos.map((repo) => [repo.relPath, repo.absPath]))
  const valid = selected.filter(
    ({ relPath, absPath }) =>
      !mounted.has(relPath) &&
      sources.get(relPath) === absPath &&
      comparablePath(absPath) !== hubPath
  )
  if (valid.length !== selected.length || (selectedHub && !includeSpecHub)) {
    setSelected(valid)
    const retained = new Set(valid.map((repo) => repo.relPath))
    if (includeSpecHub && hub) {
      retained.add(hub.repoName || getRuntimePathBasename(hub.path))
    }
    const keepValid = (values: Record<string, string>) =>
      Object.fromEntries(Object.entries(values).filter(([path]) => retained.has(path)))
    setBranches(keepValid)
    setBases(keepValid)
    setConflicts(new Map([...conflicts].filter(([path]) => retained.has(path))))
    if (!includeSpecHub) {
      setSelectedHub(undefined)
    }
    setError(
      t(
        'arbiter.picker.changed',
        'The repo list or spec hub changed. Invalid selections were cleared. Review your selection.'
      )
    )
  }
  const groups = Map.groupBy(
    filterAndSortRepos(project.discoveredRepos, query).filter(
      (repo) => !hubPath || comparablePath(repo.absPath) !== hubPath
    ),
    (repo) => repo.domainGroup
  )

  const { current, count, pending, selectedRelPaths } = useArbiterBranchPreview(
    executionHostId,
    project,
    containerName,
    changeSlug,
    changeId,
    selected,
    includeSpecHub
  )
  const blocked = busy || (count ? current?.items.length !== count : !!worktree)

  useEffect(() => {
    if (!busy && conflicts.size) {
      firstConflict.current?.focus()
      firstConflict.current?.select()
    }
  }, [conflicts, busy])

  const items = [...(current?.items ?? [])].sort(
    (a, b) => Number(conflicts.has(b.relPath)) - Number(conflicts.has(a.relPath))
  )
  const hasConflict = items.some(({ relPath, branch }) => {
    const target = Object.hasOwn(branches, relPath) ? branches[relPath].trim() : ''
    return conflicts.get(relPath) === (target || branch)
  })

  async function submit(event: React.FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault()
    if (blocked || (!worktree && !requiredName.validate())) {
      return
    }
    const selection = {
      executionHostId,
      selectedRelPaths,
      includeSpecHub,
      memberBranchOverrides: selectedOverrides(items, branches),
      memberBaseBranches: selectedOverrides(items, bases)
    }
    setBusy(true)
    setError('')
    try {
      if (worktree) {
        await client.attachSubRepos({ ...selection, worktreeId: worktree.id })
      } else {
        const result = await client.createPhysicalWorkspace({
          ...selection,
          repoId: project.repoId,
          name,
          changeSlug,
          changeId
        })
        for (const warning of result.warnings ?? []) {
          toast.warning(warning)
        }
      }
      onClose()
    } catch (reason) {
      const message = String(reason)
      const occupied = branchConflicts(message)
      setConflicts(occupied)
      setError(occupied.size ? '' : message)
      setBusy(false)
    }
  }

  const title = worktree ? attach : t('arbiter.picker.new', 'New physical workspace')
  const progress = busy
    ? t('arbiter.picker.checkout', 'Checking out…')
    : t('arbiter.picker.preview', 'Previewing…')
  const status =
    busy || pending ? (
      <DelayedLoadingStatus label={progress} />
    ) : (
      t('arbiter.picker.selected', 'Repos selected: {{count}}', { count })
    )
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent size="list" busy={busy} scrollable phoneSheet surface="security">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription className="break-all">
            <span className="font-mono text-xs">
              {executionHostId} · {worktree?.taskFolderRoot ?? project.rootPath}
            </span>
          </DialogDescription>
        </DialogHeader>
        <form className="space-y-3" onSubmit={(event) => void submit(event)}>
          <fieldset className="min-w-0 space-y-3" disabled={busy}>
            {!worktree && (
              <>
                <Label className="flex-col items-start">
                  {t('arbiter.picker.name', 'Container name')}
                  <Input
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder={t('arbiter.picker.directory', 'Single directory name')}
                    {...requiredName.props}
                  />
                </Label>
                {requiredName.hint}
                <div className="grid grid-cols-2 gap-2">
                  <Label variant="dialog-field" className="flex-col items-start">
                    {t('arbiter.picker.slug', 'Change slug')}
                    <Input
                      value={slug}
                      onChange={(event) => setSlug(event.target.value)}
                      placeholder={t('arbiter.picker.defaultName', 'Default: container name')}
                    />
                  </Label>
                  <Label variant="dialog-field" className="flex-col items-start">
                    {t('arbiter.picker.id', 'Change ID')}
                    <Input
                      value={id}
                      onChange={(event) => setId(event.target.value)}
                      placeholder={t('arbiter.picker.optional', 'Optional')}
                    />
                  </Label>
                </div>
              </>
            )}
            {hub && (
              <Label variant="dialog" className="break-all">
                {hub.mode === 'branch_pr' && (
                  <Checkbox
                    disabled={hubMounted}
                    checked={hubMounted || includeSpecHub}
                    onCheckedChange={(value) => setSelectedHub(value === true ? hubKey : undefined)}
                  />
                )}
                {t('arbiter.picker.hub', 'Spec hub ({{mode}}): {{path}}', {
                  mode:
                    hub.mode === 'main_direct'
                      ? t('arbiter.picker.direct', 'Use directly')
                      : hubMounted
                        ? attached
                        : t('arbiter.picker.separate', 'Separate branch'),
                  path: hub.path
                })}
              </Label>
            )}
            <Input
              type="search"
              aria-label={t('arbiter.picker.search', 'Search repos')}
              placeholder={t('arbiter.picker.filter', 'Search repos, paths, or business domains')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <div className="scrollbar-sleek max-h-[28dvh] overflow-y-auto">
              {!groups.size && (
                <p className="text-sm text-muted-foreground">
                  {t('arbiter.picker.empty', 'No matching repos')}
                </p>
              )}
              {Array.from(groups, ([domain, repos]) => (
                <Collapsible key={`${!!query.trim()}:${domain}`} defaultOpen>
                  <CollapsibleTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost-inset"
                      size="sm"
                      className="group w-full justify-start"
                    >
                      <ChevronRight className="group-data-[state=open]:rotate-90" />
                      <span className="truncate">{domain}</span>
                      {t('arbiter.picker.total', '({{count}})', { count: repos.length })}
                    </Button>
                  </CollapsibleTrigger>
                  <CollapsibleContent>
                    {repos.map((repo) => {
                      const { relPath, defaultBranch } = repo
                      return (
                        <div key={relPath} className="rounded-md py-2 pr-2 pl-6 hover:bg-accent">
                          <Label variant="dialog">
                            <Checkbox
                              checked={mounted.has(relPath) || selectedRelPaths.includes(relPath)}
                              disabled={mounted.has(relPath)}
                              onCheckedChange={(value) =>
                                setSelected(
                                  value === true
                                    ? [...selected, repo]
                                    : selected.filter((item) => item.relPath !== relPath)
                                )
                              }
                            />
                            <span className="font-mono text-xs break-all">{relPath}</span>
                            <span className="ml-auto truncate text-xs text-muted-foreground">
                              {mounted.has(relPath) ? attached : defaultBranch}
                            </span>
                          </Label>
                        </div>
                      )
                    })}
                  </CollapsibleContent>
                </Collapsible>
              ))}
            </div>
            {count > 0 && !containerName.trim() && (
              <p className="text-xs text-muted-foreground">
                {t('arbiter.picker.enterName', 'Enter a container name to preview branches.')}
              </p>
            )}
            {current?.error && (
              <DialogError onRetry={() => setSelected([...selected])}>{current.error}</DialogError>
            )}
            {error && <DialogError>{error}</DialogError>}
            {hasConflict && (
              <DialogError>
                {t(
                  'arbiter.picker.conflict',
                  'Another worktree has the target branch checked out. Change the conflicting branch and try again.'
                )}
              </DialogError>
            )}
            {items.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs text-muted-foreground">
                  {t(
                    'arbiter.picker.hint',
                    'Target branch / base branch · Existing branches are reused. Clear a field to restore its preview value.'
                  )}
                </p>
                <div className="scrollbar-sleek max-h-[25dvh] space-y-2 overflow-y-auto p-1">
                  {items.map(({ relPath, branch, baseBranch, isSpecHub }, index) => {
                    const repo = { path: relPath }
                    const conflict = conflicts.get(relPath)
                    const target = Object.hasOwn(branches, relPath) ? branches[relPath] : branch
                    const occupied = conflict === (target.trim() || branch)
                    return (
                      <div key={relPath} className="space-y-1">
                        <p className="font-mono text-xs break-all">
                          {isSpecHub
                            ? t('arbiter.picker.hubPath', 'Spec hub · {{path}}', repo)
                            : relPath}
                        </p>
                        {occupied && (
                          <DialogError>
                            {t('arbiter.picker.occupied', 'In use: {{conflict}}', { conflict })}
                          </DialogError>
                        )}
                        <div className="grid grid-cols-2 gap-2">
                          <Input
                            ref={index === 0 && occupied ? firstConflict : undefined}
                            variant="code"
                            aria-label={t('arbiter.picker.target', '{{path}} target branch', repo)}
                            aria-invalid={occupied}
                            value={target}
                            placeholder={branch}
                            onChange={(event) =>
                              setBranches({ ...branches, [relPath]: event.target.value })
                            }
                          />
                          <Input
                            variant="code"
                            aria-label={t('arbiter.picker.base', '{{path}} base branch', repo)}
                            value={Object.hasOwn(bases, relPath) ? bases[relPath] : baseBranch}
                            placeholder={baseBranch}
                            onChange={(event) =>
                              setBases({ ...bases, [relPath]: event.target.value })
                            }
                          />
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>
            )}
          </fieldset>
          <DialogFooter start={status}>
            <DialogCancel variant="ghost">{t('arbiter.picker.cancel', 'Cancel')}</DialogCancel>
            <Button type="submit" disabled={blocked}>
              {worktree
                ? attach
                : count
                  ? t('arbiter.picker.create', 'Create workspace')
                  : t('arbiter.picker.createEmpty', 'Create empty container')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
