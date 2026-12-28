import type { ComponentProps } from 'react'
import { AddProjectMenu } from '@/components/sidebar/project-admission/menu/AddProjectMenu'
import { SidebarWorktreeListEmptyState } from '@/components/sidebar/worktree-list/listing/EmptyState'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useArbiterAddProjectHostId } from '../store/use-arbiter-workspace-store'

export function ArbiterSidebarEmptyState(
  props: ComponentProps<typeof SidebarWorktreeListEmptyState>
): React.JSX.Element {
  const t = useTranslate()
  const hostId = useArbiterAddProjectHostId()
  return (
    <>
      {!props.projectWindowScope && (
        <div className="flex justify-center pt-3">
          <AddProjectMenu
            defaultHostId={hostId}
            onOpenEntryRequest={(entryRequest) =>
              appStoreActions.openModal('add-repo', { entryRequest })
            }
          >
            <Button variant="secondary" size="xs">
              {t('auto.components.sidebar.SidebarHeader.addProject', 'Add project')}
            </Button>
          </AddProjectMenu>
        </div>
      )}
      <SidebarWorktreeListEmptyState {...props} />
    </>
  )
}
