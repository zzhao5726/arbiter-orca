#!/usr/bin/env node

import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

const API_VERSION = '2022-11-28'
const SEMVER_CORE_RE = /^v?(\d+)\.(\d+)\.(\d+)/i
const DESKTOP_STABLE_TAG_RE = /^v(\d+)\.(\d+)\.(\d+)$/
const HEX_SHA_RE = /^[0-9a-f]{40}$/i
const UPSTREAM_MARKER_RE =
  /<!--\s*arbiter-upstream:\s*version=(\d+\.\d+\.\d+)(?:\s+sha=([0-9a-f]*))?\s*-->/i
const RELEASE_COMMIT_RE = /^release:\s*v?\d+\.\d+\.\d+/i
const REVERT_COMMIT_RE = /^Revert\s+"/i
const MAX_RELEASE_BODY_CHARS = 100_000
const MAX_SINGLE_SUMMARY_CHARS = 6_000
const MAX_EXPANDED_RELEASES = 8

function parseSemverTriple(raw) {
  const match = SEMVER_CORE_RE.exec(String(raw ?? '').trim())
  if (!match) {
    return null
  }
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  return { major, minor, patch, core: `${major}.${minor}.${patch}` }
}

function parseDesktopStableTag(tag) {
  const match = DESKTOP_STABLE_TAG_RE.exec(String(tag ?? '').trim())
  if (!match) {
    return null
  }
  const major = Number(match[1])
  const minor = Number(match[2])
  const patch = Number(match[3])
  return { tag, major, minor, patch, core: `${major}.${minor}.${patch}` }
}

function compareTriples(a, b) {
  const left = typeof a === 'string' ? parseSemverTriple(a) : a
  const right = typeof b === 'string' ? parseSemverTriple(b) : b
  if (!left || !right) {
    return 0
  }
  return left.major - right.major || left.minor - right.minor || left.patch - right.patch
}

function maxTriple(...versions) {
  let best = null
  for (const raw of versions) {
    const parsed = parseSemverTriple(raw)
    if (parsed && (!best || compareTriples(parsed, best) > 0)) {
      best = parsed
    }
  }
  return best?.core ?? ''
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function githubJson(url, token, options = {}) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': API_VERSION,
    ...(options.body ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {})
  }
  for (let attempt = 0; ; attempt += 1) {
    let res
    try {
      res = await fetch(url, {
        method: options.method ?? 'GET',
        headers,
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: AbortSignal.timeout(15_000)
      })
    } catch (error) {
      if (attempt < 2) {
        await sleep(1000 * (attempt + 1))
        continue
      }
      throw error
    }
    if (res.ok) {
      return res.status === 204 ? null : res.json()
    }
    if (res.status >= 500 && attempt < 2) {
      await sleep(1000 * (attempt + 1))
      continue
    }
    const text = await res.text().catch(() => '')
    throw new Error(`GitHub API ${res.status} for ${url}: ${text.slice(0, 300)}`)
  }
}

async function fetchDesktopStableReleasesPage(upstreamRepo, token, page) {
  const url = `https://api.github.com/repos/${upstreamRepo}/releases?per_page=50&page=${page}`
  const data = await githubJson(url, token)
  if (!Array.isArray(data)) {
    throw new Error(`Unexpected releases payload on page ${page} for ${upstreamRepo}`)
  }
  const stable = []
  for (const rel of data) {
    if (rel?.draft === true || rel?.prerelease === true) {
      continue
    }
    const parsed = parseDesktopStableTag(rel?.tag_name)
    if (!parsed) {
      continue
    }
    stable.push({
      ...parsed,
      name: typeof rel.name === 'string' ? rel.name.trim() : parsed.tag,
      body: typeof rel.body === 'string' ? rel.body : '',
      htmlUrl:
        typeof rel.html_url === 'string'
          ? rel.html_url
          : `https://github.com/${upstreamRepo}/releases/tag/${encodeURIComponent(parsed.tag)}`
    })
  }
  return { stable, isLastPage: data.length < 50 }
}

function sortReleasesDesc(releases) {
  return [...releases].sort((a, b) => compareTriples(b, a))
}

async function resolveTargetRelease(upstreamRepo, token, targetTagInput) {
  if (targetTagInput) {
    const parsed = parseDesktopStableTag(targetTagInput)
    if (!parsed) {
      throw new Error(`Invalid TARGET_TAG "${targetTagInput}"; expected vX.Y.Z`)
    }
    const rel = await githubJson(
      `https://api.github.com/repos/${upstreamRepo}/releases/tags/${encodeURIComponent(parsed.tag)}`,
      token
    )
    return {
      ...parsed,
      name: typeof rel?.name === 'string' ? rel.name.trim() : parsed.tag,
      body: typeof rel?.body === 'string' ? rel.body : '',
      htmlUrl:
        typeof rel?.html_url === 'string'
          ? rel.html_url
          : `https://github.com/${upstreamRepo}/releases/tag/${encodeURIComponent(parsed.tag)}`
    }
  }
  const { stable } = await fetchDesktopStableReleasesPage(upstreamRepo, token, 1)
  const sorted = sortReleasesDesc(stable)
  if (sorted.length === 0) {
    throw new Error(`No stable desktop releases found for ${upstreamRepo}`)
  }
  return sorted[0]
}

async function resolveForkUpstreamBase(forkRepo, upstreamRepo, sha, token) {
  const upstreamOwner = upstreamRepo.split('/')[0]
  const url = `https://api.github.com/repos/${forkRepo}/compare/${encodeURIComponent(`${upstreamOwner}:main`)}...${encodeURIComponent(sha)}`
  const data = await githubJson(url, token)
  const commit = data?.merge_base_commit
  const baseSha = typeof commit?.sha === 'string' ? commit.sha : ''
  const rawDate = commit?.commit?.committer?.date ?? commit?.commit?.author?.date ?? ''
  const parsedMs = rawDate ? Date.parse(rawDate) : Number.NaN
  return {
    baseSha,
    baseTimeMs: Number.isFinite(parsedMs) ? parsedMs : Number.NaN
  }
}

function commitSubject(entry) {
  return String(entry?.commit?.message ?? '')
    .split('\n')[0]
    .trim()
}

async function resolveIncludedUpstreamSha({
  forkRepo,
  upstreamRepo,
  sha,
  baseSha,
  baseTimeMs,
  tag,
  token
}) {
  const upstreamOwner = upstreamRepo.split('/')[0]
  // The fork may contain a release tag from a branch that has not landed on upstream main.
  const tagComparison = await githubJson(
    `https://api.github.com/repos/${forkRepo}/compare/${encodeURIComponent(`${upstreamOwner}:${tag}`)}...${encodeURIComponent(sha)}?per_page=1`,
    token
  )
  if (tagComparison.status === 'identical' || tagComparison.status === 'ahead') {
    return tagComparison.base_commit.sha
  }
  if (!baseSha) {
    return ''
  }

  const url = `https://api.github.com/repos/${upstreamRepo}/compare/${encodeURIComponent(baseSha)}...${encodeURIComponent(tag)}`
  const data = await githubJson(url, token)
  const status = data?.status
  if (status === 'identical' || status === 'behind') {
    return baseSha
  }
  const commits = Array.isArray(data?.commits) ? data.commits : []
  if (status === 'ahead') {
    return commits.length === 1 && RELEASE_COMMIT_RE.test(commitSubject(commits[0])) ? baseSha : ''
  }
  if (status !== 'diverged' || !Number.isFinite(baseTimeMs)) {
    return ''
  }
  const relevant = commits.filter((entry) => {
    const subject = commitSubject(entry)
    return !RELEASE_COMMIT_RE.test(subject) && !REVERT_COMMIT_RE.test(subject)
  })
  const hasNoNewCommits = relevant.every((entry) => {
    const authorDate = entry?.commit?.author?.date
    const authorMs = authorDate ? Date.parse(authorDate) : Number.NaN
    return Number.isNaN(authorMs) || authorMs <= baseTimeMs
  })
  return hasNoNewCommits ? baseSha : ''
}

async function resolveSyncedUpstreamVersion(forkRepo, upstreamRepo, sha, token, cachedReleases) {
  const { baseSha, baseTimeMs } = await resolveForkUpstreamBase(forkRepo, upstreamRepo, sha, token)
  if (!baseSha) {
    return { upstreamVersion: '', upstreamSha: '', releases: cachedReleases ?? [] }
  }
  const collected = cachedReleases ? [...cachedReleases] : []
  let fetchedPages = cachedReleases ? Math.max(1, Math.ceil(collected.length / 50)) : 0
  let checkedTags = new Set()

  for (let page = 1; page <= 3; page += 1) {
    let isLastPage = false
    if (page > fetchedPages) {
      const pageResult = await fetchDesktopStableReleasesPage(upstreamRepo, token, page)
      collected.push(...pageResult.stable)
      fetchedPages = page
      isLastPage = pageResult.isLastPage
    }
    const sorted = sortReleasesDesc(collected)
    for (const rel of sorted) {
      if (checkedTags.has(rel.tag)) {
        continue
      }
      checkedTags.add(rel.tag)
      const upstreamSha = await resolveIncludedUpstreamSha({
        forkRepo,
        upstreamRepo,
        sha,
        baseSha,
        baseTimeMs,
        tag: rel.tag,
        token
      })
      if (upstreamSha) {
        return { upstreamVersion: rel.core, upstreamSha, releases: sorted }
      }
    }
    if (isLastPage) {
      break
    }
  }
  return { upstreamVersion: '', upstreamSha: baseSha, releases: sortReleasesDesc(collected) }
}

async function findPreviousArbiterRelease(forkRepo, token, excludeTag) {
  const url = `https://api.github.com/repos/${forkRepo}/releases?per_page=20`
  const data = await githubJson(url, token)
  if (!Array.isArray(data)) {
    return null
  }
  return (
    data.find(
      (rel) =>
        rel?.draft !== true && typeof rel?.tag_name === 'string' && rel.tag_name !== excludeTag
    ) ?? null
  )
}

function parseUpstreamMarker(body) {
  const match = UPSTREAM_MARKER_RE.exec(String(body ?? ''))
  if (!match) {
    return null
  }
  return { version: match[1], sha: match[2] ?? '' }
}

async function fetchUpstreamReleasesCovering(upstreamRepo, token, lowerExclusive, upperInclusive) {
  const collected = []
  for (let page = 1; page <= 5; page += 1) {
    const { stable, isLastPage } = await fetchDesktopStableReleasesPage(upstreamRepo, token, page)
    collected.push(...stable)
    if (isLastPage) {
      break
    }
    if (!lowerExclusive && collected.some((rel) => rel.core === upperInclusive)) {
      break
    }
    if (lowerExclusive && stable.some((rel) => compareTriples(rel, lowerExclusive) <= 0)) {
      break
    }
  }
  const sorted = sortReleasesDesc(collected)
  if (!lowerExclusive) {
    return sorted.filter((rel) => rel.core === upperInclusive)
  }
  return sorted.filter(
    (rel) => compareTriples(rel, lowerExclusive) > 0 && compareTriples(rel, upperInclusive) <= 0
  )
}

function extractUpstreamHeadline(body) {
  const normalized = String(body ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
  const match = /^##\s+(.+)$/m.exec(normalized)
  return match ? match[1].trim() : ''
}

function extractUpstreamReleaseSummary(body) {
  let text = String(body ?? '')
    .replace(/\r\n/g, '\n')
    .trim()
  if (!text) {
    return ''
  }
  const cutIndex = text.search(/^##\s+(?:What's Changed|New Contributors)\b/m)
  if (cutIndex !== -1) {
    text = text.slice(0, cutIndex).trim()
  }
  const lines = text.split('\n')
  const kept = []
  let skippingRecent = false
  for (const line of lines) {
    if (/^###\s+Recent releases\b/.test(line)) {
      skippingRecent = true
      continue
    }
    if (skippingRecent && /^#{2,3}\s+/.test(line)) {
      skippingRecent = false
    }
    if (!skippingRecent) {
      kept.push(line)
    }
  }
  text = kept.join('\n').trim()
  text = text.replace(/^##\s+([^\n]+)/, '**$1**')
  text = text.replace(/^###\s+/gm, '#### ')
  text = text.replace(/\n{3,}/g, '\n\n').trim()
  if (text.length > MAX_SINGLE_SUMMARY_CHARS) {
    text = `${text.slice(0, MAX_SINGLE_SUMMARY_CHARS).trimEnd()}\n…`
  }
  return text
}

function formatUpstreamSection(newlyCovered, upstreamRepo) {
  const newest = newlyCovered[0].core
  const oldest = newlyCovered.at(-1).core
  const rangeLabel = newlyCovered.length === 1 ? `v${newest}` : `v${oldest} → v${newest}`
  const expanded = newlyCovered.slice(0, MAX_EXPANDED_RELEASES)
  const overflow = newlyCovered.slice(MAX_EXPANDED_RELEASES)

  const blocks = expanded.map((rel) => {
    const summary = extractUpstreamReleaseSummary(rel.body)
    const link = `> 完整上游变更列表：[${upstreamRepo} ${rel.tag}](${rel.htmlUrl})`
    const heading = `### [${upstreamRepo} ${rel.tag}](${rel.htmlUrl})`
    return summary ? `${heading}\n\n${summary}\n\n${link}` : `${heading}\n\n${link}`
  })

  if (overflow.length > 0) {
    const items = overflow.map((rel) => {
      const headline = extractUpstreamHeadline(rel.body)
      return headline
        ? `- [${upstreamRepo} ${rel.tag}](${rel.htmlUrl}) — ${headline}`
        : `- [${upstreamRepo} ${rel.tag}](${rel.htmlUrl})`
    })
    blocks.push(`### 更早同步版本\n\n${items.join('\n')}`)
  }

  return `## 上游同步更新（${upstreamRepo} ${rangeLabel}）\n\n${blocks.join('\n\n')}`
}

async function runPrepare() {
  const forkRepo = process.env.GITHUB_REPOSITORY || 'zzhao5726/arbiter-orca'
  const sha = process.env.GITHUB_SHA
  if (!sha) {
    throw new Error('GITHUB_SHA is required for prepare')
  }
  const upstreamRepo = process.env.UPSTREAM_REPO || 'stablyai/orca'
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || ''
  const pkgPath = process.env.PACKAGE_JSON_PATH || 'package.json'
  const pkgVersion = JSON.parse(fs.readFileSync(pkgPath, 'utf8')).version

  const current = await resolveSyncedUpstreamVersion(forkRepo, upstreamRepo, sha, token)
  const prevRelease = await findPreviousArbiterRelease(forkRepo, token)
  const prevTagBaseVersion = prevRelease
    ? (parseSemverTriple(prevRelease.tag_name)?.core ?? '')
    : ''

  let prevUpstreamVersion = ''
  if (prevRelease) {
    const marker = parseUpstreamMarker(prevRelease.body)
    if (marker) {
      prevUpstreamVersion = marker.version
    } else {
      const prevRef = HEX_SHA_RE.test(prevRelease.target_commitish ?? '')
        ? prevRelease.target_commitish
        : prevRelease.tag_name
      const resolvedPrev = await resolveSyncedUpstreamVersion(
        forkRepo,
        upstreamRepo,
        prevRef,
        token,
        current.releases
      )
      prevUpstreamVersion = resolvedPrev.upstreamVersion
    }
  }

  const baseVersion = maxTriple(pkgVersion, prevTagBaseVersion, current.upstreamVersion)
  if (!baseVersion) {
    throw new Error(`Unable to determine base version from pkg=${pkgVersion}`)
  }
  const utcStamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14)
  const version = `${baseVersion}-arbiter.${utcStamp}`
  const outputs = {
    version,
    tag: `v${version}`,
    short_sha: sha.slice(0, 7),
    upstream_version: current.upstreamVersion || baseVersion,
    upstream_sha: current.upstreamSha || '',
    prev_upstream_version: prevUpstreamVersion
  }

  const outputPath = process.env.GITHUB_OUTPUT
  if (outputPath) {
    const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}`)
    fs.appendFileSync(outputPath, `${lines.join('\n')}\n`)
  } else {
    process.stdout.write(`${JSON.stringify(outputs, null, 2)}\n`)
  }
}

async function runNotes() {
  const forkRepo = process.env.GITHUB_REPOSITORY || 'zzhao5726/arbiter-orca'
  const sha = process.env.GITHUB_SHA
  const tag = process.env.TAG || ''
  const shortSha = process.env.SHORT_SHA || (sha ? sha.slice(0, 7) : '')
  const upstreamVersion = parseSemverTriple(process.env.UPSTREAM_VERSION)?.core ?? ''
  const upstreamSha = (process.env.UPSTREAM_SHA || '').trim()
  const prevUpstreamVersion = parseSemverTriple(process.env.PREV_UPSTREAM_VERSION)?.core ?? ''
  const upstreamRepo = process.env.UPSTREAM_REPO || 'stablyai/orca'
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || ''

  if (!sha) {
    throw new Error('GITHUB_SHA is required for notes')
  }

  let pr = null
  try {
    const prs = await githubJson(
      `https://api.github.com/repos/${forkRepo}/commits/${sha}/pulls`,
      token
    )
    if (Array.isArray(prs)) {
      pr =
        prs.find((entry) => entry?.merged_at && entry?.base?.ref === 'release') ??
        prs.find((entry) => entry?.merged_at) ??
        null
    }
  } catch {
    pr = null
  }
  const prBody = typeof pr?.body === 'string' ? pr.body.trim() : ''

  let newlyCovered = []
  if (
    upstreamVersion &&
    (!prevUpstreamVersion || compareTriples(upstreamVersion, prevUpstreamVersion) > 0)
  ) {
    newlyCovered = await fetchUpstreamReleasesCovering(
      upstreamRepo,
      token,
      prevUpstreamVersion,
      upstreamVersion
    )
  }

  let leadBody = prBody
  if (!leadBody && newlyCovered.length === 0 && tag) {
    try {
      const generated = await githubJson(
        `https://api.github.com/repos/${forkRepo}/releases/generate-notes`,
        token,
        { method: 'POST', body: { tag_name: tag, target_commitish: sha } }
      )
      if (typeof generated?.body === 'string') {
        leadBody = generated.body.trim()
      }
    } catch {
      leadBody = ''
    }
  }

  const sections = []
  if (leadBody) {
    sections.push(leadBody)
  }
  if (newlyCovered.length > 0) {
    sections.push(formatUpstreamSection(newlyCovered, upstreamRepo))
  }

  const metaLines = [
    pr ? `来源 PR：#${pr.number} ${pr.title}（\`${shortSha}\`）` : `提交：\`${shortSha}\``
  ]
  if (upstreamVersion) {
    const baseLine = `基于上游 Orca：[v${upstreamVersion}](https://github.com/${upstreamRepo}/releases/tag/v${upstreamVersion})`
    metaLines.push(
      upstreamSha ? `${baseLine}（同步提交 \`${upstreamSha.slice(0, 7)}\`）` : baseLine
    )
  }
  const marker = `<!-- arbiter-upstream: version=${upstreamVersion} sha=${upstreamSha} -->`
  const footer = `---\n${metaLines.join('\n')}\n\n${marker}\n`

  let mainBody = sections.join('\n\n---\n\n')
  const maxMainChars = Math.max(0, MAX_RELEASE_BODY_CHARS - footer.length - 4)
  if (mainBody.length > maxMainChars) {
    mainBody = `${mainBody.slice(0, maxMainChars).trimEnd()}\n…`
  }
  const fullNotes = mainBody ? `${mainBody}\n\n${footer}` : footer

  const notesFile = process.env.NOTES_FILE
  if (notesFile) {
    fs.writeFileSync(notesFile, fullNotes)
  } else {
    process.stdout.write(fullNotes)
  }
}

async function main() {
  const command = process.argv[2]
  if (command === 'prepare') {
    await runPrepare()
    return
  }
  if (command === 'notes') {
    await runNotes()
    return
  }
  throw new Error(`Unknown command "${command ?? ''}"; expected "prepare" or "notes"`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}

export {
  compareTriples,
  fetchUpstreamReleasesCovering,
  formatUpstreamSection,
  githubJson,
  parseDesktopStableTag,
  resolveForkUpstreamBase,
  resolveIncludedUpstreamSha,
  resolveSyncedUpstreamVersion,
  resolveTargetRelease
}
