import type { UpdateStatus } from '../../../shared/updater/update-status-types'
import { prestageBunAotRuntimeForUpdate } from '../../bun-runtime/bun-aot-runtime-lifecycle'
import { rm } from '../../filesystem/asar-transparent-fs'
import type { QuitTimeInstall } from '../install/quit-time-install'
import {
  downloadAndStageMacAdhocUpdate,
  isMacAdhocSelfUpdateMode
} from '../mac-install/mac-adhoc-self-updater'
import { prepareThisProcessShipItStaging } from '../mac-install/shipit-leftover-recovery'
import type { UpdateFeed } from '../releases/update-feed'
import { getReleaseDownloadUrl } from '../releases/updater-release-readiness'
import type { AvailableUpdate } from './available-update'
import { prepareElectronUpdaterProxySession } from './electron-updater-proxy-session'
import type { TeamUpdateRules } from './team-update-rules'
import type { ActiveDownload } from './update-download-attempt'

export async function transferUpdate({
  attempt,
  feed,
  available,
  teamRules,
  quitTimeInstall,
  isActive,
  endAttempt,
  publishProgress
}: {
  attempt: ActiveDownload
  feed: UpdateFeed
  available: AvailableUpdate
  teamRules: TeamUpdateRules
  quitTimeInstall: Pick<QuitTimeInstall, 'isMacStagingDeferred'>
  isActive: () => boolean
  endAttempt: () => void
  publishProgress: (status: UpdateStatus) => void
}): Promise<void> {
  const { version } = attempt
  if (teamRules.hold(version)) {
    endAttempt()
    return
  }
  void prestageBunAotRuntimeForUpdate(version)
  const useAdhocUpdate = !attempt.localBuild && (await isMacAdhocSelfUpdateMode())
  if (!isActive()) {
    return
  }
  if (useAdhocUpdate) {
    const staged = await downloadAndStageMacAdhocUpdate({
      feedUrl: feed.pinnedReleaseFeedUrl ?? getReleaseDownloadUrl(`v${version}`),
      version,
      onProgress: (percent) => {
        if (isActive()) {
          publishProgress({ state: 'downloading', percent, version })
        }
      }
    })
    if (!isActive() || teamRules.hold(version) || available.version !== version) {
      void rm(staged.updateDir, { recursive: true, force: true }).catch(() => {})
      if (isActive()) {
        endAttempt()
      }
      return
    }
    available.endDownload()
    available.stagedMacAdhocUpdate = staged
    publishProgress({
      state: 'downloaded',
      version,
      releaseUrl: available.releaseUrl ?? undefined
    })
    return
  }

  // Squirrel stages on download completion unless staging is deferred to install.
  if (!quitTimeInstall.isMacStagingDeferred()) {
    await prepareThisProcessShipItStaging()
    if (!isActive()) {
      return
    }
    if (teamRules.hold(version)) {
      endAttempt()
      return
    }
  }
  prepareElectronUpdaterProxySession()
  const updater = feed.autoUpdater()
  const downloadPromise = attempt.token
    ? updater.downloadUpdate(attempt.token)
    : updater.downloadUpdate()
  await downloadPromise
}
