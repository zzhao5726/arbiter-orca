#!/usr/bin/env node

import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { githubJson } from './resolve-arbiter-release.mjs'

const API_VERSION = '2022-11-28'
const HOSTED_ACQUIRE_RE = /The job was not acquired by Runner of type hosted/i
const LABEL_BUILD_FAILED = 'arbiter-build-failed'
const MAX_LOG_LINES = 80
const MAX_LOG_CHARS = 8_000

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

function isAlreadyExistsError(error) {
  return error instanceof Error && error.message.startsWith('GitHub API 422 ')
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

async function main() {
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

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  })
}
