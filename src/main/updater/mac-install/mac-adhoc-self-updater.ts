import { app } from 'electron'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { constants, createWriteStream } from 'node:fs'
import { access, mkdir } from 'node:fs/promises'
import { basename, dirname, join, resolve, sep } from 'node:path'
import { finished } from 'node:stream/promises'
import { runProcess } from '@orca/process-host'
import { spawnDetachedWithoutInheritance } from '@orca/process-host/isolated-detached-spawn'
import { parse } from 'yaml'
import { isFileMissing } from '../../../shared/errors/errno-code'
import * as asar from '../../filesystem/asar-transparent-fs'
import { getMainHttpClient } from '../../network/http-client'
import { releaseSessionsForInstaller } from '../lifecycle/updater-installer-session-release'

const DOWNLOAD_TIMEOUT_MS = 15 * 60 * 1000
const PROGRESS_THROTTLE_MS = 200

export type StagedMacAdhocUpdate = {
  version: string
  srcApp: string
  extractDir: string
  updateDir: string
  targetApp: string
}

let cachedAdhocSelfUpdateMode: boolean | null = null

export function resolveMacAppBundlePath(execPath = process.execPath): string | null {
  if (process.platform !== 'darwin') {
    return null
  }
  let current = resolve(execPath)
  while (!current.endsWith('.app')) {
    const parent = dirname(current)
    if (parent === current) {
      return null
    }
    current = parent
  }
  return current
}

export async function isMacAdhocSelfUpdateMode(): Promise<boolean> {
  if (
    process.platform !== 'darwin' ||
    !app.isPackaged ||
    process.env.ORCA_FORCE_SQUIRREL_UPDATE === '1'
  ) {
    return false
  }
  if (cachedAdhocSelfUpdateMode !== null) {
    return cachedAdhocSelfUpdateMode
  }
  const bundlePath = resolveMacAppBundlePath()
  if (!bundlePath) {
    cachedAdhocSelfUpdateMode = false
    return false
  }
  // `codesign -dv` emits signature details on stderr even when exiting 0.
  const res = await runProcess({
    program: 'codesign',
    args: ['-dv', bundlePath],
    timeoutMs: 5_000,
    maxOutputBytes: 64 * 1024,
    killOnOutputLimit: true
  })
  const output = `${res.stdout}\n${res.stderr}`
  cachedAdhocSelfUpdateMode =
    res.timedOut ||
    res.code !== 0 ||
    output.includes('Signature=adhoc') ||
    !output.includes('Authority=Developer ID Application:')
  return cachedAdhocSelfUpdateMode
}

function nullIfFileMissing<T>(operation: Promise<T>): Promise<T | null> {
  return operation.catch((error: unknown) => {
    if (isFileMissing(error)) {
      return null
    }
    throw error
  })
}

async function assertMacAppBundleWritable(targetApp: string): Promise<void> {
  if (targetApp.startsWith('/Volumes/')) {
    throw new Error('无法在挂载的 DMG 镜像中直接更新，请先移至 /Applications 目录。')
  }
  try {
    await access(dirname(targetApp), constants.W_OK)
    await nullIfFileMissing(access(targetApp, constants.W_OK))
  } catch (cause) {
    throw new Error(`当前应用目录不可写（${targetApp}），请退出后使用安装包更新。`, { cause })
  }
}

async function ensureBundleInsideRoot(
  srcApp: string,
  allowedRoot: string,
  targetApp: string
): Promise<void> {
  const srcStat = await asar.lstat(srcApp)
  if (srcStat.isSymbolicLink() || !srcStat.isDirectory()) {
    throw new Error(`Invalid extracted app bundle: ${srcApp}`)
  }
  const [srcReal, rootReal] = await Promise.all([asar.realpath(srcApp), asar.realpath(allowedRoot)])
  if (srcReal !== rootReal && !srcReal.startsWith(`${rootReal}${sep}`)) {
    throw new Error(`Extracted bundle escapes staging root: ${srcReal}`)
  }
  const targetReal = await nullIfFileMissing(asar.realpath(targetApp))
  if (targetReal === null) {
    return
  }
  const overlaps =
    srcReal === targetReal ||
    srcReal.startsWith(`${targetReal}${sep}`) ||
    targetReal.startsWith(`${srcReal}${sep}`)
  if (overlaps) {
    throw new Error(`Extracted bundle overlaps target: ${targetReal}`)
  }
}

async function runDitto(args: string[]): Promise<void> {
  const result = await runProcess({ program: 'ditto', args, timeoutMs: null })
  if (result.code !== 0) {
    throw new Error(
      `ditto failed (${result.signal ?? result.code}): ${result.stderr || result.stdout}`,
      {
        cause: result
      }
    )
  }
}

function selectMacZipManifestAsset(
  raw: unknown,
  arch: string
): { name: string; sha512: string; size?: number } {
  const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
  const obj = typeof raw === 'object' && raw !== null ? raw : {}
  const rawFiles = 'files' in obj && Array.isArray(obj.files) ? obj.files : []
  const entries = rawFiles.flatMap((entry) => {
    if (typeof entry !== 'object' || entry === null) {
      return []
    }
    const name = str('url' in entry ? entry.url : 0) || str('path' in entry ? entry.path : 0)
    const sha512 = str('sha512' in entry ? entry.sha512 : 0)
    const rawSize = 'size' in entry ? entry.size : 0
    const size = typeof rawSize === 'number' && rawSize > 0 ? rawSize : undefined
    return name.toLowerCase().endsWith('.zip') && sha512 ? [{ name, sha512, size }] : []
  })
  const byArch = entries.find((e) =>
    arch === 'arm64' ? e.name.includes('-arm64') : !e.name.includes('-arm64')
  )
  const rootName = str('path' in obj ? obj.path : 0)
  const rootSha = str('sha512' in obj ? obj.sha512 : 0)
  const rootAsset =
    rootName.toLowerCase().endsWith('.zip') && rootSha
      ? { name: rootName, sha512: rootSha, size: undefined }
      : null
  const asset = byArch ?? entries[0] ?? rootAsset
  if (!asset) {
    throw new Error('latest-mac.yml 中缺少可用的 macOS .zip 更新包')
  }
  if (asset.name.includes('/') || asset.name.includes('\\') || asset.name.includes('..')) {
    throw new Error(`Unsafe asset filename: ${asset.name}`)
  }
  return asset
}

async function findAppBundleInDir(dir: string, preferredName: string): Promise<string | null> {
  const top = await asar.readdirWithFileTypes(dir)
  const subDirs = top.filter((e) => e.isDirectory() && !e.name.endsWith('.app'))
  const scanDirs = [dir, ...subDirs.map((e) => join(dir, e.name))]
  for (const current of scanDirs) {
    const entries = current === dir ? top : await asar.readdirWithFileTypes(current)
    const match =
      entries.find((e) => e.isDirectory() && e.name === preferredName) ??
      entries.find((e) => e.isDirectory() && e.name.endsWith('.app'))
    if (match) {
      return join(current, match.name)
    }
  }
  return null
}

async function downloadAndVerifyZip(
  url: string,
  zipPath: string,
  expectedSha512: string,
  knownSize: number | undefined,
  onProgress: (percent: number) => void
): Promise<void> {
  const res = await getMainHttpClient().fetch(url, {
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
  })
  if (!res.ok || !res.body) {
    throw new Error(`下载更新包失败 (HTTP ${res.status})`)
  }
  const headerLen = Number(res.headers.get('content-length'))
  const totalBytes = knownSize ?? (Number.isFinite(headerLen) && headerLen > 0 ? headerLen : 0)
  const partPath = `${zipPath}.part`
  const hash = createHash('sha512')
  const stream = createWriteStream(partPath)
  const reader = res.body.getReader()
  let downloaded = 0
  let lastPercent = -1
  let lastEmitAt = 0

  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) {
        break
      }
      if (!value?.byteLength) {
        continue
      }
      hash.update(value)
      if (!stream.write(value)) {
        await once(stream, 'drain')
      }
      downloaded += value.byteLength
      if (totalBytes > 0) {
        const pct = Math.min(99, Math.floor((downloaded / totalBytes) * 100))
        const now = Date.now()
        if (pct > lastPercent && (now - lastEmitAt >= PROGRESS_THROTTLE_MS || pct === 99)) {
          lastPercent = pct
          lastEmitAt = now
          onProgress(pct)
        }
      }
    }
    stream.end()
    await finished(stream)
  } catch (error) {
    stream.destroy()
    await asar.rm(partPath, { force: true }).catch(() => {})
    throw error
  }

  await asar.rename(partPath, zipPath)
  if (hash.digest('base64') !== expectedSha512) {
    await asar.rm(zipPath, { force: true }).catch(() => {})
    throw new Error(`更新包 SHA-512 校验失败: ${basename(zipPath)}`)
  }
}

export async function downloadAndStageMacAdhocUpdate(options: {
  feedUrl: string
  version: string
  onProgress: (percent: number) => void
}): Promise<StagedMacAdhocUpdate> {
  const targetApp = resolveMacAppBundlePath()
  if (!targetApp) {
    throw new Error('无法定位当前 Orca.app 安装路径')
  }
  await assertMacAppBundleWritable(targetApp)

  const baseFeedUrl = options.feedUrl.replace(/\/+$/, '')
  const manifestRes = await getMainHttpClient().fetch(`${baseFeedUrl}/latest-mac.yml`, {
    signal: AbortSignal.timeout(15_000)
  })
  if (!manifestRes.ok) {
    throw new Error(`获取 latest-mac.yml 失败 (HTTP ${manifestRes.status})`)
  }
  const parsed: unknown = parse(await manifestRes.text(), {
    maxAliasCount: 0,
    logLevel: 'silent'
  })
  const asset = selectMacZipManifestAsset(parsed, process.arch)

  const safeDir = options.version.replace(/[^0-9A-Za-z._-]/g, '_') || 'pending'
  const updateDir = join(app.getPath('userData'), 'arbiter-updates', safeDir)
  await asar.rm(updateDir, { recursive: true, force: true })
  await mkdir(updateDir, { recursive: true })

  const zipPath = join(updateDir, asset.name)
  const zipUrl = `${baseFeedUrl}/${encodeURIComponent(asset.name)}`
  await downloadAndVerifyZip(zipUrl, zipPath, asset.sha512, asset.size, options.onProgress)

  const extractDir = join(updateDir, 'extracted')
  await asar.rm(extractDir, { recursive: true, force: true })
  await mkdir(extractDir, { recursive: true })
  await runDitto(['-x', '-k', zipPath, extractDir])

  const srcApp = await findAppBundleInDir(extractDir, basename(targetApp))
  if (!srcApp) {
    throw new Error(`解压更新包后未找到 ${basename(targetApp)}`)
  }
  await ensureBundleInsideRoot(srcApp, extractDir, targetApp)
  await asar.rm(zipPath, { force: true }).catch(() => {})
  return { version: options.version, srcApp, extractDir, updateDir, targetApp }
}

export async function finishMacAdhocInstall(
  staged: StagedMacAdhocUpdate,
  relaunch: boolean,
  onCommit: () => void
): Promise<void> {
  await assertMacAppBundleWritable(staged.targetApp)
  await ensureBundleInsideRoot(staged.srcApp, staged.extractDir, staged.targetApp)

  const backupApp = `${staged.targetApp}.old`
  await asar.rm(backupApp, { recursive: true, force: true })
  const backupCreated = (await nullIfFileMissing(asar.rename(staged.targetApp, backupApp))) !== null

  try {
    await runDitto([staged.srcApp, staged.targetApp])
  } catch (error) {
    await asar.rm(staged.targetApp, { recursive: true, force: true }).catch(() => {})
    if (backupCreated) {
      await asar.rename(backupApp, staged.targetApp).catch(() => {})
    }
    throw error
  }

  await asar.rm(backupApp, { recursive: true, force: true }).catch(() => {})
  await runProcess({
    program: 'xattr',
    args: ['-dr', 'com.apple.quarantine', staged.targetApp],
    timeoutMs: null
  }).catch(() => {})
  await runProcess({ program: 'touch', args: [staged.targetApp], timeoutMs: null }).catch(() => {})
  await asar.rm(staged.updateDir, { recursive: true, force: true }).catch(() => {})

  releaseSessionsForInstaller()
  onCommit()
  if (relaunch) {
    const env = { ...process.env }
    delete env.ELECTRON_RUN_AS_NODE
    delete env.ORCA_BACKGROUND_LAUNCH
    delete env.NODE_OPTIONS
    spawnDetachedWithoutInheritance({
      program: 'sh',
      args: ['-c', 'sleep 0.6 && open -n "$1"', 'arbiter-relaunch', staged.targetApp],
      env
    }).unref()
  }
  app.quit()
}
