#!/usr/bin/env node

import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { githubJson } from './resolve-arbiter-release.mjs'

const API_VERSION = '2022-11-28'
const HOSTED_ACQUIRE_RE = /The job was not acquired by Runner of type hosted/i
const LABEL_BUILD_FAILED = 'arbiter-build-failed'
const PUBLISH_JOB_NAME = '发布 GitHub Release'
const ACTIVE_RUN_STATUSES = ['in_progress', 'queued', 'waiting']
const MAX_LOG_LINES = 80
const MAX_LOG_CHARS = 8_000
const MERGE_RETRY_DELAY_MS = 3_000
const MERGE_MAX_ATTEMPTS = 3

function readRequiredEnv(name) {
  const value = process.env[name]?.trim() || ''
  if (!value) {
    throw new Error(`Missing required environment variable: ${name}`)
  }
  return value
}

function appendSummary(markdown) {
  const summaryPath = process.env.GITHUB_STEP_SUMMARY
  if (!summaryPath) {
    return
  }
  fs.appendFileSync(summaryPath, `${markdown}\n`)
}

function isNotFoundError(error) {
  return error instanceof Error && error.message.startsWith('GitHub API 404 ')
}

function isAlreadyExistsError(error) {
  return error instanceof Error && error.message.startsWith('GitHub API 422 ')
}

function isIgnorableDeleteError(error) {
  return isNotFoundError(error) || isAlreadyExistsError(error)
}

function isRetryableMergeError(error) {
  return (
    error instanceof Error &&
    (error.message.startsWith('GitHub API 405 ') || error.message.startsWith('GitHub API 409 '))
  )
}

function encodeRefPath(refName) {
  return refName.split('/').map(encodeURIComponent).join('/')
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function ensureBuildFailedLabel(repo, token) {
  try {
    await githubJson(`https://api.github.com/repos/${repo}/labels`, token, {
      method: 'POST',
      body: {
        name: LABEL_BUILD_FAILED,
        color: 'b60205',
        description: 'Arbiter 预览版构建真实失败或已达排队重试上限'
      }
    })
  } catch (error) {
    if (!isAlreadyExistsError(error)) {
      throw error
    }
  }
}

async function fetchJobLogTail(repo, token, jobId) {
  const initialRes = await fetch(
    `https://api.github.com/repos/${repo}/actions/jobs/${jobId}/logs`,
    {
      method: 'GET',
      redirect: 'manual',
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': API_VERSION,
        Authorization: `Bearer ${token}`
      },
      signal: AbortSignal.timeout(15_000)
    }
  )

  let text = ''
  if (initialRes.status >= 300 && initialRes.status < 400) {
    const location = initialRes.headers.get('location')
    if (!location) {
      return '无法获取日志重定向地址'
    }
    // Strip Authorization so the PAT is never forwarded to external log storage hosts.
    const logRes = await fetch(location, {
      method: 'GET',
      signal: AbortSignal.timeout(15_000)
    })
    if (!logRes.ok) {
      return `下载日志失败: HTTP ${logRes.status}`
    }
    text = await logRes.text()
  } else if (initialRes.ok) {
    text = await initialRes.text()
  } else {
    return `请求日志失败: HTTP ${initialRes.status}`
  }

  const lines = text.split('\n')
  const tail = lines.slice(-MAX_LOG_LINES).join('\n').trimEnd()
  return tail.length > MAX_LOG_CHARS ? tail.slice(-MAX_LOG_CHARS) : tail
}

async function upsertBuildFailedIssue(repo, token, runId, title, body) {
  await ensureBuildFailedLabel(repo, token)
  const marker = `<!-- arbiter-build-failed: run=${runId} -->`
  const issues = await githubJson(
    `https://api.github.com/repos/${repo}/issues?state=open&labels=${encodeURIComponent(LABEL_BUILD_FAILED)}&per_page=100`,
    token
  )
  const existing = Array.isArray(issues)
    ? issues.find(
        (issue) =>
          !issue?.pull_request && typeof issue?.body === 'string' && issue.body.includes(marker)
      )
    : null
  if (existing) {
    const updated = await githubJson(
      `https://api.github.com/repos/${repo}/issues/${existing.number}`,
      token,
      { method: 'PATCH', body: { title, body } }
    )
    return updated.html_url
  }
  const created = await githubJson(`https://api.github.com/repos/${repo}/issues`, token, {
    method: 'POST',
    body: { title, body, labels: [LABEL_BUILD_FAILED] }
  })
  return created.html_url
}

async function isHostedRunnerAcquireTimeout(repo, token, job) {
  if (job.conclusion !== 'cancelled' || (job.steps?.length ?? 0) !== 0) {
    return { matched: false, annotations: [] }
  }
  const annotationsPayload = await githubJson(
    `https://api.github.com/repos/${repo}/check-runs/${job.id}/annotations`,
    token
  )
  const annotations = Array.isArray(annotationsPayload)
    ? annotationsPayload.map((item) => String(item?.message ?? '')).filter(Boolean)
    : []
  const matched = annotations.some((message) => HOSTED_ACQUIRE_RE.test(message))
  return { matched, annotations }
}

async function runRetry() {
  const repo = process.env.GITHUB_REPOSITORY?.trim() || 'zzhao5726/arbiter-orca'
  const token = readRequiredEnv('GH_TOKEN')
  const runId = readRequiredEnv('TARGET_RUN_ID')
  const maxAttemptsRaw = Number.parseInt(process.env.MAX_ATTEMPTS?.trim() || '30', 10)
  if (!Number.isFinite(maxAttemptsRaw) || maxAttemptsRaw < 1) {
    throw new Error(`Invalid MAX_ATTEMPTS "${process.env.MAX_ATTEMPTS}"`)
  }
  const maxAttempts = maxAttemptsRaw

  const run = await githubJson(`https://api.github.com/repos/${repo}/actions/runs/${runId}`, token)
  if (run.status !== 'completed' || run.conclusion === 'success') {
    const summary = `noop: run ${runId} status=${run.status} conclusion=${run.conclusion}`
    console.log(summary)
    appendSummary(summary)
    return
  }

  const jobsPayload = await githubJson(
    `https://api.github.com/repos/${repo}/actions/runs/${runId}/attempts/${run.run_attempt}/jobs?per_page=100`,
    token
  )
  const jobs = Array.isArray(jobsPayload?.jobs) ? jobsPayload.jobs : []
  const problemJobs = jobs.filter(
    (job) => job.conclusion !== 'success' && job.conclusion !== 'skipped'
  )
  if (problemJobs.length === 0) {
    const summary = `noop: run ${runId} attempt=${run.run_attempt} has no failed jobs`
    console.log(summary)
    appendSummary(summary)
    return
  }

  const inspections = []
  for (const job of problemJobs) {
    const check = await isHostedRunnerAcquireTimeout(repo, token, job)
    inspections.push({ job, ...check })
  }

  const allHostedAcquireTimeouts = inspections.every((entry) => entry.matched)
  if (allHostedAcquireTimeouts) {
    if (run.run_attempt < maxAttempts) {
      await githubJson(
        `https://api.github.com/repos/${repo}/actions/runs/${runId}/rerun-failed-jobs`,
        token,
        { method: 'POST' }
      )
      const summary = `已自动重跑 failed jobs：run=${runId}（attempt ${run.run_attempt} -> ${run.run_attempt + 1}/${maxAttempts}）`
      console.log(summary)
      appendSummary(summary)
      return
    }

    const detailLines = inspections.map(
      ({ job, annotations }) => `- \`${job.name}\`（job \`${job.id}\`）：${annotations.join(' / ')}`
    )
    const body = [
      `<!-- arbiter-build-failed: run=${runId} -->`,
      `- Actions Run：${run.html_url}`,
      `- 当前 Attempt：\`${run.run_attempt}\`（已达自动重试上限 \`${maxAttempts}\`）`,
      '',
      '## 未分配 Runner 的任务',
      '',
      ...detailLines
    ].join('\n')
    const issueUrl = await upsertBuildFailedIssue(
      repo,
      token,
      runId,
      `ci(arbiter): Run ${runId} 排队重试已达上限（${maxAttempts} 次）`,
      body
    )
    const summary = `已达重试上限，已记录 Issue：${issueUrl}`
    console.log(summary)
    appendSummary(summary)
    return
  }

  const reportBlocks = [
    `<!-- arbiter-build-failed: run=${runId} -->`,
    `- Actions Run：${run.html_url}`,
    `- Attempt：\`${run.run_attempt}\``,
    `- Conclusion：\`${run.conclusion}\``,
    '',
    '存在非托管 runner 分配超时的失败任务，未执行自动重跑。'
  ]

  for (const { job, matched, annotations } of inspections) {
    if (matched) {
      reportBlocks.push(
        `\n### ${job.name}（托管 runner 未分配）\n\n${annotations.map((msg) => `- ${msg}`).join('\n')}`
      )
      continue
    }
    const failedSteps = Array.isArray(job.steps)
      ? job.steps
          .filter(
            (step) =>
              step.conclusion === 'failure' ||
              step.conclusion === 'cancelled' ||
              step.conclusion === 'timed_out'
          )
          .map((step) => step.name)
      : []
    const logTail = await fetchJobLogTail(repo, token, job.id)
    reportBlocks.push(
      [
        `\n### ${job.name}（\`${job.conclusion}\`，job \`${job.id}\`）`,
        '',
        failedSteps.length > 0
          ? `失败步骤：${failedSteps.map((s) => `\`${s}\``).join('、')}`
          : '失败步骤：无（未进入步骤或整 job 中止）',
        '',
        '```text',
        logTail,
        '```'
      ].join('\n')
    )
  }

  const issueUrl = await upsertBuildFailedIssue(
    repo,
    token,
    runId,
    `ci(arbiter): 预览版构建失败（Run ${runId}）`,
    reportBlocks.join('\n')
  )
  const summary = `检测到真实构建失败，未自动重跑，已记录 Issue：${issueUrl}`
  console.log(summary)
  appendSummary(summary)
}

async function hasOtherActivePreviewRun(repo, token, currentRunId) {
  for (const status of ACTIVE_RUN_STATUSES) {
    const payload = await githubJson(
      `https://api.github.com/repos/${repo}/actions/workflows/arbiter-preview.yml/runs?status=${status}&per_page=10`,
      token
    )
    const runs = Array.isArray(payload?.workflow_runs) ? payload.workflow_runs : []
    if (runs.some((entry) => String(entry?.id) !== String(currentRunId))) {
      return true
    }
  }
  return false
}

async function deleteBranchIgnoreMissing(repo, token, branch) {
  try {
    await githubJson(
      `https://api.github.com/repos/${repo}/git/refs/heads/${encodeRefPath(branch)}`,
      token,
      { method: 'DELETE' }
    )
    return true
  } catch (error) {
    if (isIgnorableDeleteError(error)) {
      return false
    }
    throw error
  }
}

async function runMergeRelease() {
  const repo = process.env.GITHUB_REPOSITORY?.trim() || 'zzhao5726/arbiter-orca'
  const owner = repo.split('/')[0]
  const token = readRequiredEnv('GH_TOKEN')
  const runId = readRequiredEnv('TARGET_RUN_ID')

  const run = await githubJson(`https://api.github.com/repos/${repo}/actions/runs/${runId}`, token)
  if (run.status !== 'completed' || run.conclusion !== 'success') {
    const summary = `noop: run ${runId} status=${run.status} conclusion=${run.conclusion}`
    console.log(summary)
    appendSummary(summary)
    return
  }
  if (run.head_branch !== 'release') {
    const summary = `noop: run ${runId} head_branch=${run.head_branch}（非 release 分支）`
    console.log(summary)
    appendSummary(summary)
    return
  }

  const jobsPayload = await githubJson(
    `https://api.github.com/repos/${repo}/actions/runs/${runId}/attempts/${run.run_attempt}/jobs?per_page=100`,
    token
  )
  const jobs = Array.isArray(jobsPayload?.jobs) ? jobsPayload.jobs : []
  const publishJob = jobs.find((job) => job?.name === PUBLISH_JOB_NAME)
  if (!publishJob || publishJob.conclusion !== 'success') {
    const summary = `noop: run ${runId} 未完成发布任务（publish conclusion=${publishJob?.conclusion ?? 'missing'}）`
    console.log(summary)
    appendSummary(summary)
    return
  }

  let releaseRef
  try {
    releaseRef = await githubJson(
      `https://api.github.com/repos/${repo}/git/ref/heads/release`,
      token
    )
  } catch (error) {
    if (isNotFoundError(error)) {
      const summary = `noop: release 分支已不存在（run ${runId}）`
      console.log(summary)
      appendSummary(summary)
      return
    }
    throw error
  }
  if (releaseRef?.object?.sha !== run.head_sha) {
    const summary = `noop: release SHA 已变更（ref=${releaseRef?.object?.sha ?? 'unknown'} run=${run.head_sha}）`
    console.log(summary)
    appendSummary(summary)
    return
  }

  if (await hasOtherActivePreviewRun(repo, token, runId)) {
    const summary = `noop: 存在其他进行中的 Arbiter 预览版任务，跳过合并 release（run ${runId}）`
    console.log(summary)
    appendSummary(summary)
    return
  }

  const releases = await githubJson(
    `https://api.github.com/repos/${repo}/releases?per_page=10`,
    token
  )
  const releaseEntry = Array.isArray(releases)
    ? releases.find((item) => !item?.draft && item?.target_commitish === run.head_sha)
    : null
  const releaseTag = releaseEntry?.tag_name || run.head_sha.slice(0, 10)
  const releaseUrl = releaseEntry?.html_url || ''

  const compare = await githubJson(
    `https://api.github.com/repos/${repo}/compare/main...release`,
    token
  )
  let prUrl = ''
  if ((compare?.ahead_by ?? 0) > 0) {
    const openPrs = await githubJson(
      `https://api.github.com/repos/${repo}/pulls?state=open&base=main&head=${encodeURIComponent(`${owner}:release`)}`,
      token
    )
    let pr = Array.isArray(openPrs) && openPrs.length > 0 ? openPrs[0] : null
    if (!pr) {
      const bodyLines = [
        `构建与 Release 发布已成功，自动保留 Merge commit 将 \`release\` 合并回 \`main\`。`,
        '',
        `- Actions Run：${run.html_url}`,
        `- \`release\` SHA：\`${run.head_sha}\``
      ]
      if (releaseUrl) {
        bodyLines.push(`- Release：${releaseUrl}`)
      }
      pr = await githubJson(`https://api.github.com/repos/${repo}/pulls`, token, {
        method: 'POST',
        body: {
          title: `chore(release): 自动合并 release 回 main（${releaseTag}）`,
          head: 'release',
          base: 'main',
          body: bodyLines.join('\n')
        }
      })
    }
    prUrl = pr.html_url

    let lastError = null
    for (let attempt = 1; attempt <= MERGE_MAX_ATTEMPTS; attempt += 1) {
      try {
        await githubJson(`https://api.github.com/repos/${repo}/pulls/${pr.number}/merge`, token, {
          method: 'PUT',
          body: { merge_method: 'merge' }
        })
        lastError = null
        break
      } catch (error) {
        lastError = error
        if (!isRetryableMergeError(error) || attempt === MERGE_MAX_ATTEMPTS) {
          break
        }
        await sleep(MERGE_RETRY_DELAY_MS)
      }
    }
    if (lastError) {
      const errorText = lastError instanceof Error ? lastError.message : String(lastError)
      const body = [
        `<!-- arbiter-build-failed: run=${runId} -->`,
        `- Actions Run：${run.html_url}`,
        `- PR：${prUrl}`,
        `- \`release\` SHA：\`${run.head_sha}\``,
        '',
        '自动合并 `release` 回 `main` 失败，已保留 `release` 分支待人工处理。',
        '',
        '```text',
        errorText,
        '```'
      ].join('\n')
      await upsertBuildFailedIssue(
        repo,
        token,
        runId,
        `ci(arbiter): 自动合并 release 回 main 失败（${releaseTag}）`,
        body
      )
      throw lastError
    }
  }

  const deletedBranches = []
  if (await deleteBranchIgnoreMissing(repo, token, 'release')) {
    deletedBranches.push('release')
  }

  const matchingRefs = await githubJson(
    `https://api.github.com/repos/${repo}/git/matching-refs/heads/sync/upstream-`,
    token
  )
  const syncRefs = Array.isArray(matchingRefs) ? matchingRefs : []
  for (const item of syncRefs) {
    const refName = item?.ref
    if (typeof refName !== 'string' || !refName.startsWith('refs/heads/')) {
      continue
    }
    const branch = refName.slice('refs/heads/'.length)
    const branchCompare = await githubJson(
      `https://api.github.com/repos/${repo}/compare/main...${encodeRefPath(branch)}`,
      token
    )
    if ((branchCompare?.ahead_by ?? 0) === 0) {
      if (await deleteBranchIgnoreMissing(repo, token, branch)) {
        deletedBranches.push(branch)
      }
    }
  }

  const summaryLines = [
    prUrl
      ? `已自动保留 Merge commit 合并 \`release\` 回 \`main\`：${prUrl}`
      : `\`release\` 与 \`main\` 无新增差异，已跳过建 PR（run ${runId}）`,
    deletedBranches.length > 0
      ? `已清理远端分支：${deletedBranches.map((b) => `\`${b}\``).join('、')}`
      : '无需要清理的远端分支'
  ]
  const summary = summaryLines.join('\n')
  console.log(summary)
  appendSummary(summary)
}

async function main() {
  const command = process.argv[2] || 'retry'
  if (command === 'retry') {
    await runRetry()
    return
  }
  if (command === 'merge-release') {
    await runMergeRelease()
    return
  }
  throw new Error(`Unknown command "${command}"; expected "retry" or "merge-release"`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
