#!/usr/bin/env node

import fs from 'node:fs'
import path from 'node:path'

const REPO_ROOT = path.resolve(process.env.REPO_ROOT || process.cwd())

const REQUIRED_FILES = [
  '.github/workflows/arbiter-preview.yml',
  '.github/workflows/arbiter-upstream-sync.yml',
  '.github/workflows/arbiter-preview-retry.yml',
  'config/scripts/release/arbiter/hydrate-upstream-orcad-prebuilds.mjs',
  'config/scripts/release/arbiter/resolve-arbiter-release.mjs',
  'config/scripts/release/arbiter/sign-mac-custom.mjs',
  'src/main/updater/mac-install/mac-adhoc-self-updater.ts',
  'src/main/arbiter/aggregate-project.ts',
  'src/renderer/src/arbiter/sidebar/ArbiterSidebarHosts.tsx',
  'src/shared/arbiter/types.ts'
]

const REQUIRED_MARKERS = [
  {
    file: 'src/shared/updater/release-channel.ts',
    markers: ["MAIN_RELEASE_REPO = 'zzhao5726/arbiter-orca'"]
  },
  {
    file: 'config/electron-builder.config.cjs',
    markers: [
      'ORCA_MAC_CUSTOM_SIGN_IDENTITY',
      'sign-mac-custom.mjs',
      "owner: 'zzhao5726'",
      "repo: 'arbiter-orca'"
    ]
  },
  {
    file: 'src/main/updater/lifecycle/update-downloads.ts',
    markers: ['await transferUpdate']
  },
  {
    file: 'src/main/updater/lifecycle/update-download-transfer.ts',
    markers: ['stagedMacAdhocUpdate', 'downloadAndStageMacAdhocUpdate']
  },
  {
    file: 'src/main/updater/install/update-installer.ts',
    markers: ['finishMacAdhocInstall']
  },
  {
    file: 'src/main/updater/lifecycle/updater-setup.ts',
    markers: ['MAIN_RELEASE_REPO']
  },
  {
    file: 'src/main/updater/releases/updater-changelog.ts',
    markers: ['MAIN_RELEASE_REPO', 'ArbiterReleaseSummary']
  },
  {
    file: 'src/renderer/src/components/sidebar/index.tsx',
    markers: ['ArbiterSidebarHosts', 'ArbiterSidebar.WorkspaceList', 'ArbiterSidebar.DialogHosts']
  },
  {
    file: 'src/main/ipc/filesystem/watchers/filesystem-watcher-ipc-registration.ts',
    markers: ['isArbiterAggregateRoot']
  },
  {
    file: '.github/workflows/arbiter-preview.yml',
    markers: ['hydrate-upstream-orcad-prebuilds.mjs']
  },
  {
    file: '.github/workflows/node-server-tests.yml',
    markers: ['!inputs.build_template', 'macos-latest']
  },
  {
    file: 'AGENTS.md',
    markers: ['# Arbiter Fork 更新与发布规范']
  },
  {
    file: 'src/shared/plugins/languages/protected-copy-keys.json',
    markers: ['"arbiter.']
  }
]

const I18N_FILES = [
  'src/renderer/src/i18n/locales/en.json',
  'src/renderer/src/i18n/locales/zh.json'
]

const failures = []

for (const relPath of REQUIRED_FILES) {
  const fullPath = path.join(REPO_ROOT, relPath)
  if (!fs.existsSync(fullPath)) {
    failures.push(`缺少必需文件: ${relPath}`)
    continue
  }
  const stat = fs.statSync(fullPath)
  if (!stat.isFile() || stat.size === 0) {
    failures.push(`必需文件为空或非普通文件: ${relPath}`)
  }
}

for (const { file, markers } of REQUIRED_MARKERS) {
  const fullPath = path.join(REPO_ROOT, file)
  if (!fs.existsSync(fullPath)) {
    failures.push(`缺少包含定制标记的文件: ${file}`)
    continue
  }
  const content = fs.readFileSync(fullPath, 'utf8')
  for (const marker of markers) {
    if (!content.includes(marker)) {
      failures.push(`文件 ${file} 缺少定制标记: ${marker}`)
    }
  }
}

for (const relPath of I18N_FILES) {
  const fullPath = path.join(REPO_ROOT, relPath)
  if (!fs.existsSync(fullPath)) {
    failures.push(`缺少国际化文件: ${relPath}`)
    continue
  }
  let parsed
  try {
    parsed = JSON.parse(fs.readFileSync(fullPath, 'utf8'))
  } catch (error) {
    failures.push(
      `国际化文件 ${relPath} JSON 解析失败: ${error instanceof Error ? error.message : String(error)}`
    )
    continue
  }
  const arbiterSection = parsed?.arbiter
  if (
    typeof arbiterSection !== 'object' ||
    arbiterSection === null ||
    Array.isArray(arbiterSection) ||
    Object.keys(arbiterSection).length === 0
  ) {
    failures.push(`国际化文件 ${relPath} 缺少非空顶层 arbiter 对象`)
  }
}

if (failures.length > 0) {
  console.error('Arbiter 定制点校验失败:')
  for (const item of failures) {
    console.error(`- ${item}`)
  }
  process.exit(1)
}

console.log(
  `Arbiter 定制点校验通过（文件 ${REQUIRED_FILES.length} 个、标记文件 ${REQUIRED_MARKERS.length} 个、国际化文件 ${I18N_FILES.length} 个）。`
)
