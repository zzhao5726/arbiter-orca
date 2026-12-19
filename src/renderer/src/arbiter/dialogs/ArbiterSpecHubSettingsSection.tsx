import { Folder, Pencil } from 'lucide-react'
import type { SpecHubConfig } from '../../../../shared/arbiter/types'
import { getRuntimePathBasename } from '../../../../shared/file-access/cross-platform-path'
import { Button } from '@/components/ui/button'
import { DialogWarning } from '@/components/ui/dialog-parts'
import type { useFieldError } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'

type Props = {
  mode: SpecHubConfig['mode'] | 'off'
  path: string
  repoName: string
  pickingPath: boolean
  hubPathError: ReturnType<typeof useFieldError>
  onModeChange: (mode: SpecHubConfig['mode'] | 'off') => void
  onPickPath: () => void
  onRepoNameChange: (repoName: string) => void
}

export function ArbiterSpecHubSettingsSection({
  mode,
  path,
  repoName,
  pickingPath,
  hubPathError,
  onModeChange,
  onPickPath,
  onRepoNameChange
}: Props): React.JSX.Element {
  const t = useTranslate()

  return (
    <div className="space-y-2">
      <Label htmlFor="arbiter-spec-mode">
        {t('arbiter.config.hub', 'Requirements repository (SpecHub)')}
      </Label>
      <Select
        value={mode}
        onValueChange={(value) => {
          if (value === 'off' || value === 'branch_pr' || value === 'main_direct') {
            onModeChange(value)
          }
        }}
      >
        <SelectTrigger id="arbiter-spec-mode" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="off">{t('arbiter.config.off', 'Do not link')}</SelectItem>
          <SelectItem value="branch_pr">
            {t('arbiter.config.branch', 'Use a separate branch and mount on demand')}
          </SelectItem>
          <SelectItem value="main_direct">
            {t('arbiter.config.direct', 'Use the original directory directly')}
          </SelectItem>
        </SelectContent>
      </Select>
      {mode !== 'off' && (
        <>
          <Label variant="dialog-field" htmlFor="arbiter-spec-path">
            {t(
              'arbiter.config.path',
              'Absolute path on the host (may be outside the aggregate root)'
            )}
          </Label>
          {path.trim() ? (
            <div
              className={cn(
                'flex min-w-0 items-center gap-2 rounded-md border bg-background px-3 py-1.5',
                hubPathError.props['aria-invalid'] ? 'border-destructive' : 'border-input'
              )}
            >
              <span className="min-w-0 flex-1 truncate font-mono text-xs" title={path}>
                {path}
              </span>
              <Button
                id="arbiter-spec-path"
                type="button"
                variant="ghost-muted"
                size="xs"
                disabled={pickingPath}
                onClick={onPickPath}
                {...hubPathError.props}
              >
                <Pencil />
                {t('arbiter.config.changePath', 'Change')}
              </Button>
            </div>
          ) : (
            <Button
              id="arbiter-spec-path"
              type="button"
              variant="outline"
              className="w-full justify-start"
              disabled={pickingPath}
              onClick={onPickPath}
              {...hubPathError.props}
            >
              <Folder />
              {t('arbiter.config.choosePath', 'Choose folder…')}
            </Button>
          )}
          {hubPathError.hint}
          <Label variant="dialog-field" htmlFor="arbiter-spec-name">
            {t('arbiter.config.name', 'Repository name (optional)')}
          </Label>
          <Input
            id="arbiter-spec-name"
            value={repoName}
            placeholder={getRuntimePathBasename(path.trim()) || undefined}
            onChange={(event) => onRepoNameChange(event.target.value)}
          />
          {mode === 'main_direct' && (
            <DialogWarning>
              {t(
                'arbiter.config.warning',
                'This path will be added to the file access allowlist. All workspaces will read from and write to the same directory directly.'
              )}
            </DialogWarning>
          )}
        </>
      )}
    </div>
  )
}
