import type { useRequiredField } from '@/components/ui/field-error'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { useTranslate } from '@/i18n/use-translate'

type Props = {
  name: string
  onNameChange: (value: string) => void
  requiredName: ReturnType<typeof useRequiredField>
  slug: string
  onSlugChange: (value: string) => void
  id: string
  onIdChange: (value: string) => void
  codeTemplate: string
  onCodeTemplateChange: (value: string) => void
  codePlaceholder: string
  showSpecTemplate: boolean
  specTemplate: string
  onSpecTemplateChange: (value: string) => void
  specPlaceholder: string
}

export function ArbiterPhysicalCreationFields({
  name,
  onNameChange,
  requiredName,
  slug,
  onSlugChange,
  id,
  onIdChange,
  codeTemplate,
  onCodeTemplateChange,
  codePlaceholder,
  showSpecTemplate,
  specTemplate,
  onSpecTemplateChange,
  specPlaceholder
}: Props): React.JSX.Element {
  const t = useTranslate()
  const codeField = (
    <Label variant="dialog-field" className="flex-col items-start">
      {t('arbiter.config.codeTemplate', 'Code repository branch template')}
      <Input
        variant="code"
        value={codeTemplate}
        placeholder={codePlaceholder}
        onChange={(event) => onCodeTemplateChange(event.target.value)}
      />
    </Label>
  )

  return (
    <>
      <Label className="flex-col items-start">
        {t('arbiter.picker.name', 'Task folder name')}
        <Input
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
          placeholder={t('arbiter.picker.directory', 'Sidebar display name')}
          {...requiredName.props}
        />
      </Label>
      {requiredName.hint}
      <div className="grid grid-cols-2 gap-2">
        <Label variant="dialog-field" className="flex-col items-start">
          {t('arbiter.picker.slug', 'Change slug')}
          <Input
            value={slug}
            onChange={(event) => onSlugChange(event.target.value)}
            placeholder={t(
              'arbiter.picker.defaultName',
              'Directory name & {slug} (default: task folder name)'
            )}
          />
        </Label>
        <Label variant="dialog-field" className="flex-col items-start">
          {t('arbiter.picker.id', 'Change ID')}
          <Input
            value={id}
            onChange={(event) => onIdChange(event.target.value)}
            placeholder={t('arbiter.picker.optional', 'Optional')}
          />
        </Label>
      </div>
      {showSpecTemplate ? (
        <div className="grid grid-cols-2 gap-2">
          {codeField}
          <Label variant="dialog-field" className="flex-col items-start">
            {t('arbiter.config.hubTemplate', 'SpecHub branch template')}
            <Input
              variant="code"
              value={specTemplate}
              placeholder={specPlaceholder}
              onChange={(event) => onSpecTemplateChange(event.target.value)}
            />
          </Label>
        </div>
      ) : (
        codeField
      )}
      <p className="text-xs text-muted-foreground">
        {t(
          'arbiter.config.variables',
          'Available variables: {slug} for the change slug, {change_id} for the change ID, and {repo} for the repository name.'
        )}
      </p>
    </>
  )
}
