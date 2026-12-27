#!/usr/bin/env node

import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import {
  compareTriples,
  fetchDesktopStableReleasesPage,
  fetchUpstreamReleasesCovering,
  formatUpstreamSection,
  githubJson,
  parseDesktopStableTag,
  resolveForkUpstreamBase,
  resolveIncludedUpstreamSha,
  resolveSyncedUpstreamVersion,
  sortReleasesDesc
} from './resolve-arbiter-release.mjs'

const LABEL_NEEDS_AGENT = 'arbiter-sync-needs-agent'
const LABEL_IN_PROGRESS = 'arbiter-sync-in-progress'
const LABEL_BLOCKED = 'arbiter-sync-blocked'
const AGENT_SYNC_LABELS = [LABEL_NEEDS_AGENT, LABEL_IN_PROGRESS, LABEL_BLOCKED]
const SYNC_LABEL_SPECS = [
  {
    name: LABEL_NEEDS_AGENT,
    color: 'd93f0b',
    description: '上游同步存在冲突或校验失败，待 Agent 处理'
  },
  { name: LABEL_IN_PROGRESS, color: 'fbca04', description: 'Agent 正在处理上游同步' },
  { name: LABEL_BLOCKED, color: 'b60205', description: '上游同步自动处理受阻，待人工介入' }
]
const MAX_ERROR_LOG_CHARS = 10_000
const MAX_CHECKS_FAILED_ATTEMPTS = 2
const ACTIVE_RUN_STATUSES = ['in_progress', 'queued', 'waiting']

function encodeRefPath(refName) {
  return refName.split('/').map(encodeURIComponent).join('/')
}

function parseIssueAttempts(issueBody) {
  if (typeof issueBody !== 'string') {
    return 0
  }
  const match = issueBody.match(/<!--\s*arbiter-sync:[^>]*\battempts=(\d+)\b[^>]*-->/)
  return match ? Number.parseInt(match[1], 10) : 0
}

function readRequiredEnv(name) {
  const value = process.env[name]?.trim() || ''
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`)
  }
  return value
}

function writeOutputs(outputs) {
  const outputPath = process.env.GITHUB_OUTPUT
  if (!outputPath) {
    process.stdout.write(`${JSON.stringify(outputs, null, 2)}\n`)
    return
  }
  const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}`)
  fs.appendFileSync(outputPath, `${lines.join('\n')}\n`)
}

function appendSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) {
    return
  }
  fs.appendFileSync(summaryPath, `${markdown}\n`)
}

function syncMarkerPrefix(tag) {
  return `<!-- arbiter-sync: tag=${tag} `
}

function isNotFoundError(error) {
  return error instanceof Error && error.message.startsWith('GitHub API 404 ')
}

function isAlreadyExistsError(error) {
  return error instanceof Error && error.message.startsWith('GitHub API 422 ')
}

function currentRunUrl(forkRepo) {
  const runId = process.env.GITHUB_RUN_ID?.trim()
  if (!runId) {
    return ''
  }
  const serverUrl = process.env.GITHUB_SERVER_URL?.trim() || 'https://github.com'
  return `${serverUrl}/${forkRepo}/actions/runs/${runId}`
}

async function ensureLabels(forkRepo, token) {
  for (const label of SYNC_LABEL_SPECS) {
    try {
      await githubJson(`https://api.github.com/repos/${forkRepo}/labels`, token, {
        method: 'POST',
        body: label
      })
    } catch (error) {
      if (!isAlreadyExistsError(error)) {
        throw error
      }
    }
  }
}

async function findOpenIssueByTag(forkRepo, token, tag) {
  const marker = syncMarkerPrefix(tag)
  const issues = await githubJson(
    `https://api.github.com/repos/${forkRepo}/issues?state=open&per_page=100`,
    token
  )
  if (!Array.isArray(issues)) {
    return null
  }
  return (
    issues.find(
      (issue) =>
        !issue?.pull_request && typeof issue?.body === 'string' && issue.body.includes(marker)
    ) ?? null
  )
}

function issueLabelNames(issue) {
  if (!Array.isArray(issue?.labels)) {
    return []
  }
  return issue.labels
    .map((label) => (typeof label === 'string' ? label : label?.name))
    .filter((name) => typeof name === 'string')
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

async function buildUpstreamSection(upstreamRepo, token, prevUpstreamVersion, targetTag) {
  const parsedTarget = parseDesktopStableTag(targetTag)
  if (!parsedTarget) {
    return ''
  }
  if (prevUpstreamVersion && compareTriples(parsedTarget.core, prevUpstreamVersion) <= 0) {
    return ''
  }
  const covered = await fetchUpstreamReleasesCovering(
    upstreamRepo,
    token,
    prevUpstreamVersion,
    parsedTarget.core
  )
  return covered.length > 0 ? formatUpstreamSection(covered, upstreamRepo) : ''
}

async function runDetect() {
  const forkRepo = process.env.GITHUB_REPOSITORY?.trim() || 'zzhao5726/arbiter-orca'
  const forkOwner = forkRepo.split('/')[0]
  const upstreamRepo = process.env.UPSTREAM_REPO?.trim() || 'stablyai/orca'
  const token = readRequiredEnv('GH_TOKEN')
  const targetTagInput = process.env.TARGET_TAG?.trim() || ''
  const sourceBranch = process.env.SOURCE_BRANCH?.trim() || ''
  const forceRun = process.env.FORCE_RUN?.trim() === 'true'

  const mainRef = await githubJson(
    `https://api.github.com/repos/${forkRepo}/git/ref/heads/main`,
    token
  )
  const mainSha = mainRef?.object?.sha
  if (typeof mainSha !== 'string' || !mainSha) {
    throw new Error(`Unable to resolve main branch SHA for ${forkRepo}`)
  }

  if (sourceBranch) {
    if (!sourceBranch.startsWith('sync/upstream-')) {
      throw new Error(`Invalid SOURCE_BRANCH "${sourceBranch}"; expected sync/upstream-*`)
    }
    const sourceRef = await githubJson(
      `https://api.github.com/repos/${forkRepo}/git/ref/heads/${encodeRefPath(sourceBranch)}`,
      token
    )
    if (typeof sourceRef?.object?.sha !== 'string' || !sourceRef.object.sha) {
      throw new Error(`Unable to resolve source branch SHA for ${sourceBranch}`)
    }
    const resolvedTagInput = targetTagInput || sourceBranch.slice('sync/upstream-'.length)
    const target = await resolveTargetRelease(upstreamRepo, token, resolvedTagInput)
    const { baseSha, baseTimeMs } = await resolveForkUpstreamBase(
      forkRepo,
      upstreamRepo,
      mainSha,
      token
    )
    const current = await resolveSyncedUpstreamVersion(forkRepo, upstreamRepo, mainSha, token)

    const includedSha = await resolveIncludedUpstreamSha({
      forkRepo,
      upstreamRepo,
      sha: mainSha,
      baseSha,
      baseTimeMs,
      tag: target.tag,
      token
    })
    if (includedSha) {
      writeOutputs({
        action: 'noop',
        reason: 'already_synced',
        target_tag: target.tag,
        target_version: target.core,
        prev_upstream_version: current.upstreamVersion,
        main_sha: mainSha,
        branch: sourceBranch
      })
      return
    }

    writeOutputs({
      action: 'validate_branch',
      target_tag: target.tag,
      target_version: target.core,
      prev_upstream_version: current.upstreamVersion,
      main_sha: mainSha,
      branch: sourceBranch
    })
    return
  }

  const target = await resolveTargetRelease(upstreamRepo, token, targetTagInput)
  const { baseSha, baseTimeMs } = await resolveForkUpstreamBase(
    forkRepo,
    upstreamRepo,
    mainSha,
    token
  )
  const current = await resolveSyncedUpstreamVersion(forkRepo, upstreamRepo, mainSha, token)

  const includedSha = await resolveIncludedUpstreamSha({
    forkRepo,
    upstreamRepo,
    sha: mainSha,
    baseSha,
    baseTimeMs,
    tag: target.tag,
    token
  })
  if (includedSha) {
    writeOutputs({
      action: 'noop',
      reason: 'already_synced',
      target_tag: target.tag,
      target_version: target.core,
      prev_upstream_version: current.upstreamVersion,
      main_sha: mainSha
    })
    return
  }

  const branch = `sync/upstream-${target.tag}`
  const openPrs = await githubJson(
    `https://api.github.com/repos/${forkRepo}/pulls?state=open&head=${encodeURIComponent(`${forkOwner}:${branch}`)}`,
    token
  )
  if (Array.isArray(openPrs) && openPrs.length > 0) {
    writeOutputs({
      action: 'noop',
      reason: 'open_pr_exists',
      target_tag: target.tag,
      target_version: target.core,
      prev_upstream_version: current.upstreamVersion,
      main_sha: mainSha,
      branch
    })
    return
  }

  if (!forceRun) {
    const existingIssue = await findOpenIssueByTag(forkRepo, token, target.tag)
    const labels = existingIssue ? issueLabelNames(existingIssue) : []
    if (existingIssue && labels.some((name) => AGENT_SYNC_LABELS.includes(name))) {
      writeOutputs({
        action: 'noop',
        reason: 'open_issue_exists',
        target_tag: target.tag,
        target_version: target.core,
        prev_upstream_version: current.upstreamVersion,
        main_sha: mainSha,
        branch
      })
      return
    }
  }

  writeOutputs({
    action: 'sync',
    target_tag: target.tag,
    target_version: target.core,
    prev_upstream_version: current.upstreamVersion,
    main_sha: mainSha,
    branch
  })
}

async function reportFailure({
  forkRepo,
  upstreamRepo,
  token,
  failureKind,
  targetTag,
  prevUpstreamVersion,
  mainSha,
  branch,
  conflictFilesPath,
  errorLogPath
}) {
  await ensureLabels(forkRepo, token)
  const existingIssue = await findOpenIssueByTag(forkRepo, token, targetTag)
  const prevAttempts = parseIssueAttempts(existingIssue?.body)
  const nextAttempts =
    failureKind === 'checks_failed'
      ? prevAttempts + 1
      : failureKind === 'merge_conflict'
        ? 0
        : prevAttempts
  const runUrl = currentRunUrl(forkRepo)
  const marker = `<!-- arbiter-sync: tag=${targetTag} base=${mainSha} branch=${branch} kind=${failureKind} attempts=${nextAttempts} -->`

  const sections = [marker]
  const metaLines = [
    `- 目标版本：\`${targetTag}\`（${upstreamRepo}）`,
    `- 基线 \`main\`：\`${mainSha}\``,
    `- 目标分支：\`${branch}\``,
    `- 失败类型：\`${failureKind}\``
  ]
  if (prevUpstreamVersion) {
    metaLines.push(`- 当前已同步上游版本：\`v${prevUpstreamVersion}\``)
  }
  if (runUrl) {
    metaLines.push(`- Actions Run：${runUrl}`)
  }
  sections.push(metaLines.join('\n'))

  if (failureKind === 'release_busy') {
    sections.push(
      [
        '## 说明',
        '',
        `同步分支 \`${branch}\` 已通过自动合并与全部静态校验并推送到远端，但当前仓库存在进行中的 \`release\` 分支或 \`Arbiter 预览版\` 构建任务，未覆盖或创建 PR。`,
        '',
        '待当前 `release` 完成验收合并并清理后，可重新触发 `Arbiter 上游同步` 或手动基于该分支提 PR 到 `release`。'
      ].join('\n')
    )
  } else {
    if (conflictFilesPath && fs.existsSync(conflictFilesPath)) {
      const files = fs
        .readFileSync(conflictFilesPath, 'utf8')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
      if (files.length > 0) {
        const fileList = files.map((file) => `- \`${file}\``).join('\n')
        sections.push(`## 冲突文件清单（${files.length} 个）\n\n${fileList}`)
      }
    }

    if (errorLogPath && fs.existsSync(errorLogPath)) {
      const rawLog = fs.readFileSync(errorLogPath, 'utf8')
      const clipped =
        rawLog.length > MAX_ERROR_LOG_CHARS
          ? `…（已截断前 ${rawLog.length - MAX_ERROR_LOG_CHARS} 字符）\n${rawLog.slice(-MAX_ERROR_LOG_CHARS)}`
          : rawLog
      if (clipped.trim()) {
        sections.push(`## 校验失败日志\n\n\`\`\`text\n${clipped.trimEnd()}\n\`\`\``)
      }
    }

    sections.push(
      [
        '## 处理步骤',
        '',
        '```bash',
        'git fetch origin --prune && git fetch upstream --tags',
        `git checkout -B ${branch} origin/main`,
        `git merge --no-ff --no-commit ${targetTag}`,
        '```',
        '',
        '完成要求（服务器侧不执行 `pnpm install`、`typecheck` 或编译）：',
        '- 保留 Merge commit（禁止 Squash / Rebase），保持 `pnpm-lock.yaml` 与目标上游 Tag 一致。',
        '- 仅执行零依赖校验：`git diff --quiet <TAG> -- pnpm-lock.yaml` 和 `node config/scripts/release/arbiter/verify-arbiter-customizations.mjs`。',
        `- 推送分支后触发云端校验与构建：\`gh workflow run arbiter-upstream-sync.yml -f target_tag=${targetTag} -f source_branch=${branch} -f force_run=true\`。`,
        `- 连续 \`checks_failed\` 达 ${MAX_CHECKS_FAILED_ATTEMPTS} 次将自动标记 \`${LABEL_BLOCKED}\` 转人工处理。`
      ].join('\n')
    )
  }

  const upstreamSection = await buildUpstreamSection(
    upstreamRepo,
    token,
    prevUpstreamVersion,
    targetTag
  )
  if (upstreamSection) {
    sections.push(upstreamSection)
  }

  const body = sections.join('\n\n')
  const title =
    failureKind === 'release_busy'
      ? `chore(sync): ${targetTag} 已推送，等待 release 空闲`
      : failureKind === 'checks_failed'
        ? `chore(sync): ${targetTag} 上游同步校验失败，待处理`
        : `chore(sync): ${targetTag} 上游同步存在冲突，待处理`

  if (existingIssue) {
    const labels = issueLabelNames(existingIssue)
    const stripped = labels.filter((name) => !AGENT_SYNC_LABELS.includes(name))
    let nextLabels = labels
    if (failureKind === 'checks_failed') {
      nextLabels =
        nextAttempts >= MAX_CHECKS_FAILED_ATTEMPTS
          ? [...stripped, LABEL_BLOCKED]
          : [...stripped, LABEL_NEEDS_AGENT]
    } else if (
      failureKind !== 'release_busy' &&
      !labels.includes(LABEL_IN_PROGRESS) &&
      !labels.includes(LABEL_BLOCKED) &&
      !labels.includes(LABEL_NEEDS_AGENT)
    ) {
      nextLabels = [...labels, LABEL_NEEDS_AGENT]
    }
    const updated = await githubJson(
      `https://api.github.com/repos/${forkRepo}/issues/${existingIssue.number}`,
      token,
      { method: 'PATCH', body: { title, body, labels: nextLabels } }
    )
    appendSummary(`已更新同步 Issue：${updated.html_url}`)
    writeOutputs({ issue_number: String(updated.number), issue_url: updated.html_url })
    return
  }

  const initialLabels =
    failureKind === 'release_busy'
      ? []
      : failureKind === 'checks_failed' && nextAttempts >= MAX_CHECKS_FAILED_ATTEMPTS
        ? [LABEL_BLOCKED]
        : [LABEL_NEEDS_AGENT]
  const created = await githubJson(`https://api.github.com/repos/${forkRepo}/issues`, token, {
    method: 'POST',
    body: { title, body, labels: initialLabels }
  })
  appendSummary(`已创建同步 Issue：${created.html_url}`)
  writeOutputs({ issue_number: String(created.number), issue_url: created.html_url })
}

async function runReportFailure() {
  const forkRepo = process.env.GITHUB_REPOSITORY?.trim() || 'zzhao5726/arbiter-orca'
  const upstreamRepo = process.env.UPSTREAM_REPO?.trim() || 'stablyai/orca'
  const token = readRequiredEnv('GH_TOKEN')
  const failureKind = readRequiredEnv('FAILURE_KIND')
  if (!['merge_conflict', 'checks_failed', 'release_busy'].includes(failureKind)) {
    throw new Error(`Invalid FAILURE_KIND "${failureKind}"`)
  }
  await reportFailure({
    forkRepo,
    upstreamRepo,
    token,
    failureKind,
    targetTag: readRequiredEnv('TARGET_TAG'),
    prevUpstreamVersion: process.env.PREV_UPSTREAM_VERSION?.trim() || '',
    mainSha: readRequiredEnv('MAIN_SHA'),
    branch: readRequiredEnv('BRANCH'),
    conflictFilesPath: process.env.CONFLICT_FILES_PATH?.trim() || '',
    errorLogPath: process.env.ERROR_LOG_PATH?.trim() || ''
  })
}

async function releaseBranchExists(forkRepo, token) {
  try {
    await githubJson(`https://api.github.com/repos/${forkRepo}/git/ref/heads/release`, token)
    return true
  } catch (error) {
    if (isNotFoundError(error)) {
      return false
    }
    throw error
  }
}

async function hasActivePreviewRun(forkRepo, token) {
  for (const status of ACTIVE_RUN_STATUSES) {
    const payload = await githubJson(
      `https://api.github.com/repos/${forkRepo}/actions/workflows/arbiter-preview.yml/runs?status=${status}&per_page=5`,
      token
    )
    if (Array.isArray(payload?.workflow_runs) && payload.workflow_runs.length > 0) {
      return true
    }
  }
  return false
}

async function closeResolvedIssue(forkRepo, token, targetTag, prUrl) {
  const issue = await findOpenIssueByTag(forkRepo, token, targetTag)
  if (!issue) {
    return
  }
  await githubJson(
    `https://api.github.com/repos/${forkRepo}/issues/${issue.number}/comments`,
    token,
    {
      method: 'POST',
      body: { body: `上游 \`${targetTag}\` 已完成同步并合入 \`release\`：${prUrl}` }
    }
  )
  const remainingLabels = issueLabelNames(issue).filter((name) => !AGENT_SYNC_LABELS.includes(name))
  await githubJson(`https://api.github.com/repos/${forkRepo}/issues/${issue.number}`, token, {
    method: 'PATCH',
    body: { state: 'closed', labels: remainingLabels }
  })
}

async function runPublishPr() {
  const forkRepo = process.env.GITHUB_REPOSITORY?.trim() || 'zzhao5726/arbiter-orca'
  const upstreamRepo = process.env.UPSTREAM_REPO?.trim() || 'stablyai/orca'
  const token = readRequiredEnv('GH_TOKEN')
  const targetTag = readRequiredEnv('TARGET_TAG')
  const prevUpstreamVersion = process.env.PREV_UPSTREAM_VERSION?.trim() || ''
  const mainSha = readRequiredEnv('MAIN_SHA')
  const branch = readRequiredEnv('BRANCH')
  const autoMergeRelease = (process.env.AUTO_MERGE_RELEASE?.trim() || 'true') === 'true'

  const busy =
    (await releaseBranchExists(forkRepo, token)) || (await hasActivePreviewRun(forkRepo, token))
  if (busy) {
    await reportFailure({
      forkRepo,
      upstreamRepo,
      token,
      failureKind: 'release_busy',
      targetTag,
      prevUpstreamVersion,
      mainSha,
      branch,
      conflictFilesPath: '',
      errorLogPath: ''
    })
    writeOutputs({ result: 'release_busy' })
    return
  }

  // Creating refs/heads/release does not trigger arbiter-preview.yml (workflow ignores branch creation).
  await githubJson(`https://api.github.com/repos/${forkRepo}/git/refs`, token, {
    method: 'POST',
    body: { ref: 'refs/heads/release', sha: mainSha }
  })

  const upstreamSection = await buildUpstreamSection(
    upstreamRepo,
    token,
    prevUpstreamVersion,
    targetTag
  )
  const bodySections = [
    `同步上游 \`${upstreamRepo}\` 稳定版 \`${targetTag}\` 至 \`release\`（基线 \`main\`：\`${mainSha}\`）。`,
    [
      '### 自动校验结果',
      '',
      '- `pnpm-lock.yaml` 与目标上游 Tag 一致',
      '- `verify-arbiter-customizations.mjs` 通过',
      '- RPC 参数目录与本地化目录校验通过',
      '- `pnpm run typecheck:ci` 通过'
    ].join('\n')
  ]
  if (upstreamSection) {
    bodySections.push(upstreamSection)
  }
  bodySections.push(`<!-- arbiter-sync: tag=${targetTag} base=${mainSha} branch=${branch} -->`)

  const pr = await githubJson(`https://api.github.com/repos/${forkRepo}/pulls`, token, {
    method: 'POST',
    body: {
      title: `chore(sync): 同步上游 ${upstreamRepo} ${targetTag}`,
      head: branch,
      base: 'release',
      body: bodySections.join('\n\n')
    }
  })

  let merged = false
  if (autoMergeRelease) {
    await githubJson(`https://api.github.com/repos/${forkRepo}/pulls/${pr.number}/merge`, token, {
      method: 'PUT',
      body: { merge_method: 'merge' }
    })
    merged = true
    await closeResolvedIssue(forkRepo, token, targetTag, pr.html_url)
  }

  appendSummary(
    merged
      ? `已创建并保留 Merge commit 合并 PR #${pr.number} 到 \`release\`：${pr.html_url}`
      : `已创建 PR #${pr.number} 到 \`release\`（未开启自动合并）：${pr.html_url}`
  )
  writeOutputs({
    result: merged ? 'merged_to_release' : 'pr_created',
    pr_number: String(pr.number),
    pr_url: pr.html_url
  })
}

async function main() {
  const command = process.argv[2]
  if (command === 'detect') {
    await runDetect()
    return
  }
  if (command === 'report-failure') {
    await runReportFailure()
    return
  }
  if (command === 'publish-pr') {
    await runPublishPr()
    return
  }
  throw new Error(
    `Unknown command "${command ?? ''}"; expected "detect", "report-failure", or "publish-pr"`
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
