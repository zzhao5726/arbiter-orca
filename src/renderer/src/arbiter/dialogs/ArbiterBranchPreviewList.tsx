import type { RefObject } from 'react'
import type { BranchPreviewItem } from '../../../../shared/arbiter/types'
import { DialogError } from '@/components/ui/dialog-parts'
import { Input } from '@/components/ui/input'
import { useTranslate } from '@/i18n/use-translate'

type Props = {
  items: BranchPreviewItem[]
  branches: Record<string, string>
  onBranchesChange: (next: Record<string, string>) => void
  bases: Record<string, string>
  onBasesChange: (next: Record<string, string>) => void
  conflicts: ReadonlyMap<string, string>
  firstConflictRef: RefObject<HTMLInputElement | null>
}

export function ArbiterBranchPreviewList({
  items,
  branches,
  onBranchesChange,
  bases,
  onBasesChange,
  conflicts,
  firstConflictRef
}: Props): React.JSX.Element | null {
  const t = useTranslate()
  if (!items.length) {
    return null
  }
  return (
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
                {isSpecHub ? t('arbiter.picker.hubPath', 'Spec hub · {{path}}', repo) : relPath}
              </p>
              {occupied && (
                <DialogError>
                  {t('arbiter.picker.occupied', 'In use: {{conflict}}', { conflict })}
                </DialogError>
              )}
              <div className="grid grid-cols-2 gap-2">
                <Input
                  ref={index === 0 && occupied ? firstConflictRef : undefined}
                  variant="code"
                  aria-label={t('arbiter.picker.target', '{{path}} target branch', repo)}
                  aria-invalid={occupied}
                  value={target}
                  placeholder={branch}
                  onChange={(event) =>
                    onBranchesChange({ ...branches, [relPath]: event.target.value })
                  }
                />
                <Input
                  variant="code"
                  aria-label={t('arbiter.picker.base', '{{path}} base branch', repo)}
                  value={Object.hasOwn(bases, relPath) ? bases[relPath] : baseBranch}
                  placeholder={baseBranch}
                  onChange={(event) => onBasesChange({ ...bases, [relPath]: event.target.value })}
                />
              </div>
            </div>
          )
        })}
      </div>
    </div>
  )
}
