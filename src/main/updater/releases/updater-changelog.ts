import { mainSessionFetch } from '../../network/main-session-fetch'
import {
  getReleaseNotesUrlForVersion,
  MAIN_RELEASE_REPO,
  normalizeTagToVersion
} from '../../../shared/updater/release-channel'
import type { ChangelogData } from '../../../shared/updater/update-status-types'
import { compareVersions } from './updater-fallback'
import { rejectReleaseApiToken, resolveReleaseApiToken } from './updater-release-api-token'

type ChangelogEntry = {
  version: string
  title: string
  description: string
  mediaUrl?: string
  releaseNotesUrl: string
}
type UpstreamChangelogResult = {
  exact: boolean
  entry: ChangelogEntry
  releasesBehind: number | null
}
type ArbiterReleaseSummary = {
  title: string
  arbiterSummary: string
  hasUpstreamSection: boolean
  upstreamHeadline: string
  upstreamSummary: string
  releaseNotesUrl: string
}

const CORE_VERSION_RE = /^v?(\d+\.\d+\.\d+)/i
const PR_META_RE = /^来源 PR：#\d+\s+(.+?)（`[^`]+`）$/m
const UPSTREAM_SECTION_RE = /^##\s+上游同步更新[^\n]*$/m
const MAX_DESCRIPTION_CHARS = 320
const MAX_ARBITER_PREFIX_CHARS = 160
const FETCH_TIMEOUT_MS = 5_000

function extractCoreVersion(version: string): string | null {
  return CORE_VERSION_RE.exec(version.trim())?.[1] ?? null
}

function isValidEntry(entry: unknown): entry is ChangelogEntry {
  if (typeof entry !== 'object' || entry === null) {
    return false
  }
  const hasStr = (key: string): boolean =>
    key in entry && typeof Reflect.get(entry, key) === 'string'
  const nonEmpty = (key: string): boolean =>
    hasStr(key) && String(Reflect.get(entry, key)).trim().length > 0
  return (
    hasStr('version') && nonEmpty('title') && nonEmpty('description') && hasStr('releaseNotesUrl')
  )
}

function truncateText(text: string, maxChars: number): string {
  const trimmed = text.trim()
  return trimmed.length <= maxChars ? trimmed : `${trimmed.slice(0, maxChars - 1).trimEnd()}…`
}

function stripMarkdownToPlainText(markdown: string, maxChars: number): string {
  const lines = markdown
    .replace(/\r\n/g, '\n')
    .split('\n')
    .filter((line) => !line.trim().startsWith('> 完整上游变更列表：'))
    .map((line) =>
      line
        .replace(/^#{1,6}\s+/, '')
        .replace(/^[-*+]\s+/, '')
        .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/__([^_]+)__/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .trim()
    )
    .filter(Boolean)
  return truncateText(lines.join(' '), maxChars)
}

function stripFooterSection(body: string): string {
  const lines = body.replace(/\r\n/g, '\n').split('\n')
  const lastDivider = lines.findLastIndex((line) => line.trim() === '---')
  if (lastDivider === -1) {
    return lines.join('\n').trim()
  }
  const tail = lines.slice(lastDivider + 1).join('\n')
  const isMetaFooter =
    tail.includes('来源 PR：') || tail.includes('基于上游 Orca：') || /^提交：`/m.test(tail.trim())
  return (isMetaFooter ? lines.slice(0, lastDivider) : lines).join('\n').trim()
}

function parseArbiterReleaseBody(
  rawBody: string,
  releaseName: string,
  fallbackTitle: string,
  releaseNotesUrl: string
): ArbiterReleaseSummary | null {
  const uncommented = rawBody
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/\r\n/g, '\n')
    .trim()
  const withoutFooter = uncommented ? stripFooterSection(uncommented) : ''
  if (!withoutFooter) {
    return null
  }
  const prTitle = PR_META_RE.exec(uncommented)?.[1]?.trim() ?? ''
  const sectionMatch = UPSTREAM_SECTION_RE.exec(withoutFooter)
  const arbiterRaw = sectionMatch
    ? withoutFooter
        .slice(0, sectionMatch.index)
        .replace(/\n---\s*$/, '')
        .trim()
    : withoutFooter
  const upstreamRaw = sectionMatch
    ? withoutFooter.slice(sectionMatch.index + sectionMatch[0].length).trim()
    : ''

  let upstreamHeadline = ''
  let upstreamBodyForSummary = upstreamRaw
  if (sectionMatch && upstreamRaw) {
    const boldMatch = /^\*\*([^*]+)\*\*$/m.exec(upstreamRaw)
    upstreamHeadline = boldMatch
      ? boldMatch[1].trim()
      : sectionMatch[0].replace(/^##\s+/, '').trim()
    upstreamBodyForSummary = (
      boldMatch ? upstreamRaw.replace(boldMatch[0], '') : upstreamRaw
    ).replace(/^###\s+[^\n]*$/gm, '')
  }

  const arbiterSummary = arbiterRaw
    ? stripMarkdownToPlainText(arbiterRaw, MAX_DESCRIPTION_CHARS)
    : ''
  const upstreamSummary = upstreamBodyForSummary
    ? stripMarkdownToPlainText(upstreamBodyForSummary, MAX_DESCRIPTION_CHARS)
    : ''
  if (!arbiterSummary && !upstreamSummary) {
    return null
  }
  return {
    title: upstreamHeadline || prTitle || releaseName.trim() || fallbackTitle,
    arbiterSummary,
    hasUpstreamSection: Boolean(sectionMatch),
    upstreamHeadline,
    upstreamSummary,
    releaseNotesUrl
  }
}

async function fetchUpstreamChangelog(
  incomingCore: string,
  localCore: string | null
): Promise<UpstreamChangelogResult | null> {
  const res = await mainSessionFetch('https://orca.dev/whats-new/changelog.json', {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
  })
  if (!res.ok) {
    return null
  }
  const json: unknown = await res.json()
  if (!Array.isArray(json)) {
    return null
  }
  const entries = json.filter(isValidEntry)
  const localIndex = localCore
    ? entries.findIndex((entry) => extractCoreVersion(entry.version) === localCore)
    : -1
  const incomingIndex = entries.findIndex(
    (entry) => extractCoreVersion(entry.version) === incomingCore
  )
  const releasesBehind = (targetIndex: number): number | null =>
    localIndex !== -1 && localIndex - targetIndex > 0 ? localIndex - targetIndex : null

  if (incomingIndex !== -1) {
    return {
      exact: true,
      entry: entries[incomingIndex],
      releasesBehind: releasesBehind(incomingIndex)
    }
  }
  for (const candidate of entries) {
    const candidateCore = extractCoreVersion(candidate.version)
    if (!candidateCore || compareVersions(candidateCore, incomingCore) > 0) {
      continue
    }
    if (localCore !== null && compareVersions(candidateCore, localCore) <= 0) {
      continue
    }
    return { exact: false, entry: candidate, releasesBehind: releasesBehind(0) }
  }
  return null
}

async function fetchArbiterReleaseSummary(
  incomingVersion: string
): Promise<ArbiterReleaseSummary | null> {
  const tag = `v${normalizeTagToVersion(incomingVersion)}`
  const url = `https://api.github.com/repos/${MAIN_RELEASE_REPO}/releases/tags/${encodeURIComponent(tag)}`
  const credential = await resolveReleaseApiToken()
  const request = (token: string | null): Promise<Response> =>
    mainSessionFetch(url, {
      headers: {
        Accept: 'application/vnd.github+json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS)
    })

  let res = await request(credential?.token ?? null)
  if (credential && res.status === 401) {
    rejectReleaseApiToken()
    res = await request(null)
  }
  if (!res.ok) {
    return null
  }
  const payload: unknown = await res.json()
  if (typeof payload !== 'object' || payload === null) {
    return null
  }
  const str = (key: string): string => {
    const value: unknown = Reflect.get(payload, key)
    return typeof value === 'string' ? value : ''
  }
  const htmlUrl = str('html_url').trim() || getReleaseNotesUrlForVersion(incomingVersion)
  return parseArbiterReleaseBody(str('body'), str('name'), `Arbiter Orca ${tag}`, htmlUrl)
}

function mergeDescriptions(arbiterSummary: string, upstreamDescription: string): string {
  const upstream = upstreamDescription.trim()
  if (!arbiterSummary) {
    return upstream
  }
  const prefix = truncateText(arbiterSummary, MAX_ARBITER_PREFIX_CHARS)
  return upstream ? `${prefix}\n${upstream}` : prefix
}

function buildChangelogData(
  title: string,
  description: string,
  releaseNotesUrl: string,
  releasesBehind: number | null,
  mediaUrl?: string
): ChangelogData {
  return {
    release: {
      title,
      description,
      ...(typeof mediaUrl === 'string' && mediaUrl ? { mediaUrl } : {}),
      releaseNotesUrl
    },
    releasesBehind
  }
}

export async function fetchChangelog(
  incomingVersion: string,
  localVersion: string
): Promise<ChangelogData | null> {
  const incomingCore = extractCoreVersion(incomingVersion)
  const localCore = extractCoreVersion(localVersion)
  const upstreamAdvanced =
    incomingCore !== null && (localCore === null || compareVersions(incomingCore, localCore) > 0)

  const [githubSummary, upstreamSummary] = await Promise.all([
    fetchArbiterReleaseSummary(incomingVersion).catch(() => null),
    upstreamAdvanced
      ? fetchUpstreamChangelog(incomingCore, localCore).catch(() => null)
      : Promise.resolve(null)
  ])
  const releaseNotesUrl =
    githubSummary?.releaseNotesUrl ?? getReleaseNotesUrlForVersion(incomingVersion)

  if (!upstreamAdvanced) {
    return githubSummary
      ? buildChangelogData(
          githubSummary.title,
          githubSummary.arbiterSummary || githubSummary.title,
          releaseNotesUrl,
          null
        )
      : null
  }
  if (upstreamSummary && (upstreamSummary.exact || !githubSummary?.hasUpstreamSection)) {
    return buildChangelogData(
      upstreamSummary.entry.title,
      mergeDescriptions(githubSummary?.arbiterSummary ?? '', upstreamSummary.entry.description),
      releaseNotesUrl,
      upstreamSummary.releasesBehind,
      upstreamSummary.entry.mediaUrl
    )
  }
  if (!githubSummary) {
    return null
  }
  const description = githubSummary.hasUpstreamSection
    ? mergeDescriptions(
        githubSummary.arbiterSummary,
        githubSummary.upstreamSummary || githubSummary.title
      )
    : githubSummary.arbiterSummary || githubSummary.title
  return buildChangelogData(
    (githubSummary.hasUpstreamSection ? githubSummary.upstreamHeadline : '') || githubSummary.title,
    description,
    releaseNotesUrl,
    githubSummary.hasUpstreamSection ? (upstreamSummary?.releasesBehind ?? null) : null
  )
}
