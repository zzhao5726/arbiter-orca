import { FolderTree } from 'lucide-react'
import { useId, useState } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useTranslate } from '@/i18n/use-translate'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  arbiterWorkspaceClient,
  emitArbiterWorkspacesChanged
} from '../runtime/arbiter-workspace-client'
import {
  useArbiterCatalogHostId,
  useArbiterHostLabel,
  useArbiterWorkspaceStore
} from '../store/use-arbiter-workspace-store'

export function ArbiterSidebarSettingsToggle(): React.JSX.Element {
  const executionHostId = useArbiterCatalogHostId()
  return <ArbiterHostToggle key={executionHostId} executionHostId={executionHostId} />
}

export function ArbiterSidebarMenuItem(): React.JSX.Element {
  const t = useTranslate()
  const executionHostId = useArbiterCatalogHostId()
  const snapshot = useArbiterWorkspaceStore(executionHostId)
  const [saving, setSaving] = useState(false)
  const enabled = snapshot?.featureFlags.sidebarEnabled ?? false
  const disabled = saving || !snapshot
  const toggle = (): void => {
    setSaving(true)
    void arbiterWorkspaceClient
      .updateGlobalConfig({ executionHostId, sidebarEnabled: !enabled })
      .then(() => {
        emitArbiterWorkspacesChanged({ executionHostId })
      })
      .catch((error) => toast.error(String(error)))
      .finally(() => setSaving(false))
  }
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem disabled={disabled} onSelect={toggle}>
        <FolderTree className="size-3.5" />
        {enabled
          ? t('arbiter.sidebar.switchBack', 'Switch to native sidebar')
          : t('arbiter.sidebar.switchToArbiter', 'Switch to Arbiter sidebar')}
      </DropdownMenuItem>
    </>
  )
}

export function ArbiterHostToggle({
  executionHostId,
  toolbar = false
}: {
  executionHostId: ExecutionHostId
  toolbar?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const hostLabel = useArbiterHostLabel(executionHostId)
  const id = useId()
  const snapshot = useArbiterWorkspaceStore(executionHostId)
  const [saving, setSaving] = useState(false)
  const disabled = saving || !snapshot
  const enabled = snapshot?.featureFlags.sidebarEnabled ?? false

  function update(sidebarEnabled: boolean): void {
    setSaving(true)
    void arbiterWorkspaceClient
      .updateGlobalConfig({ executionHostId, sidebarEnabled })
      .then(() => {
        emitArbiterWorkspacesChanged({ executionHostId })
      })
      .catch((error) => toast.error(String(error)))
      .finally(() => setSaving(false))
  }

  if (toolbar) {
    return (
      <Button variant="ghost" size="xs" disabled={disabled} onClick={() => update(!enabled)}>
        {enabled
          ? t('arbiter.sidebar.switchBack', 'Switch to native sidebar')
          : t('arbiter.sidebar.switchToArbiter', 'Switch to Arbiter sidebar')}
      </Button>
    )
  }
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <div className="min-w-0 space-y-1">
        <Label htmlFor={id}>{t('arbiter.sidebar.tree', 'Arbiter workspace tree')}</Label>
        <p className="text-settings-detail text-muted-foreground">
          {executionHostId.startsWith('ssh:')
            ? t(
                'arbiter.sidebar.sshUnsupported',
                'Direct SSH hosts do not support aggregate workspaces.'
              )
            : t(
                'arbiter.sidebar.treeHint',
                'Show workspaces, mounted subrepos, and sessions by project in the sidebar on {{host}}.',
                { host: hostLabel }
              )}
        </p>
      </div>
      <Switch id={id} checked={enabled} disabled={disabled} onCheckedChange={update} />
    </div>
  )
}
