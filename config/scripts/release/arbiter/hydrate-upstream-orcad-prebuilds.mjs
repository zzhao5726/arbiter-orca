#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import {
  COMPAT_SERVER_TARGETS,
  NODE_RUNTIME_PIN,
  ORCAD_TEMPLATE_TARGETS
} from '../../../../src/shared/node-runtime/node-runtime-pin.ts'
import {
  ORCAD_NODE_PTY_DIR,
  ORCAD_PROCESS_QUERY_FILENAME,
  ORCAD_PROCESS_QUERY_SLOT_FILE,
  ORCAD_PROVIDER_EXEC_FILENAME,
  ORCAD_PROVIDER_EXEC_SLOT_FILE,
  ORCAD_TERMINAL_HOST_FILENAME,
  ORCAD_TERMINAL_HOST_SLOT_FILE,
  ORCAD_WINDOWS_CLI_LAUNCHER_FILENAME,
  ORCAD_WINDOWS_PROCESS_TREE_FILENAME,
  ORCAD_WINDOWS_REGISTRY_FILENAME,
  ORCAD_WINDOWS_SECURITY_FILENAME,
  ORCAD_WORKTREE_COW_CLONE_FILENAME,
  ORCAD_WORKTREE_COW_CLONE_SLOT_FILE,
  isOrcadExecutableArtifact,
  orcadNodePtySlotFiles,
  orcadTargetShipsProcessQuery
} from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import {
  COMPAT_SLOT_ADDONS,
  SLOT_NAPI_VERSION,
  findSlotProblems,
  isCompatSlot,
  mergeManifest,
  sha256Of,
  slotNeedsProviderExec,
  slotNeedsTerminalHost,
  slotNeedsWorktreeCowClone
} from '../../orcad-distribution/prebuilds/orcad-prebuild-slot-contents.mjs'

const REPO_ROOT = resolve(import.meta.dirname, '../../../..')
const VERSION_RE = /^\d+\.\d+\.\d+$/
const TARGETS_ARCHIVE_PREFIX = 'Orca.app/Contents/Resources/orcad-template/targets'
const WINDOWS_ARCHES = ['x64', 'arm64']

function parseArgs(argv) {
  let upstreamVersion = ''
  let upstreamRepo = process.env.UPSTREAM_REPO || 'stablyai/orca'
  let targetsDir = ''
  let workRoot = REPO_ROOT

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    const value = argv[i + 1]
    if (!value || value.startsWith('--')) {
      throw new Error(`参数 ${arg} 缺少取值`)
    }
    if (arg === '--upstream-version') {
      upstreamVersion = value.replace(/^v/, '')
    } else if (arg === '--upstream-repo') {
      upstreamRepo = value
    } else if (arg === '--targets-dir') {
      targetsDir = resolve(value)
    } else if (arg === '--work-root') {
      workRoot = resolve(value)
    } else {
      throw new Error(`不支持的参数: ${arg}`)
    }
    i += 1
  }

  if (!targetsDir && !VERSION_RE.test(upstreamVersion)) {
    throw new Error(
      `未指定 --targets-dir 时必须提供合法的 --upstream-version（形如 1.4.322），当前值: ${upstreamVersion || '(空)'}`
    )
  }

  return { upstreamVersion, upstreamRepo, targetsDir, workRoot }
}

function copyArtifact(source, destination, executable = false) {
  mkdirSync(dirname(destination), { recursive: true })
  copyFileSync(source, destination)
  if (executable && process.platform !== 'win32') {
    chmodSync(destination, 0o755)
  }
}

function hydrateFromTargetsDir(targetsDir, workRoot) {
  const prebuildsDir = join(workRoot, 'out', 'orcad-prebuilds')
  const nodePtyVersion = JSON.parse(
    readFileSync(join(REPO_ROOT, 'node_modules/node-pty/package.json'), 'utf8')
  ).version

  rmSync(prebuildsDir, { recursive: true, force: true })
  mkdirSync(prebuildsDir, { recursive: true })

  const slots = [
    ...ORCAD_TEMPLATE_TARGETS,
    ...COMPAT_SERVER_TARGETS.filter((slot) => existsSync(join(targetsDir, slot)))
  ]

  let manifest = null
  for (const slot of slots) {
    const slotSrcDir = join(targetsDir, slot)
    const slotDstDir = join(prebuildsDir, slot)
    const files = {}

    for (const file of orcadNodePtySlotFiles(slot)) {
      const src = join(
        slotSrcDir,
        ...ORCAD_NODE_PTY_DIR.split('/'),
        'build',
        'Release',
        ...file.split('/')
      )
      const dst = join(slotDstDir, ...file.split('/'))
      copyArtifact(src, dst, isOrcadExecutableArtifact(file))
      files[file] = sha256Of(dst)
    }

    if (slotNeedsProviderExec(slot)) {
      const src = join(slotSrcDir, ...ORCAD_PROVIDER_EXEC_FILENAME.split('/'))
      const dst = join(slotDstDir, ...ORCAD_PROVIDER_EXEC_SLOT_FILE.split('/'))
      copyArtifact(src, dst, true)
      files[ORCAD_PROVIDER_EXEC_SLOT_FILE] = sha256Of(dst)
    }

    if (slotNeedsTerminalHost(slot)) {
      const src = join(slotSrcDir, ...ORCAD_TERMINAL_HOST_FILENAME.split('/'))
      const dst = join(slotDstDir, ...ORCAD_TERMINAL_HOST_SLOT_FILE.split('/'))
      copyArtifact(src, dst, true)
      files[ORCAD_TERMINAL_HOST_SLOT_FILE] = sha256Of(dst)
    }

    if (slotNeedsWorktreeCowClone(slot)) {
      const src = join(slotSrcDir, ...ORCAD_WORKTREE_COW_CLONE_FILENAME.split('/'))
      const dst = join(slotDstDir, ...ORCAD_WORKTREE_COW_CLONE_SLOT_FILE.split('/'))
      copyArtifact(src, dst, true)
      files[ORCAD_WORKTREE_COW_CLONE_SLOT_FILE] = sha256Of(dst)
    }

    if (orcadTargetShipsProcessQuery(slot)) {
      const src = join(slotSrcDir, ...ORCAD_PROCESS_QUERY_FILENAME.split('/'))
      const dst = join(slotDstDir, ...ORCAD_PROCESS_QUERY_SLOT_FILE.split('/'))
      copyArtifact(src, dst, true)
      files[ORCAD_PROCESS_QUERY_SLOT_FILE] = sha256Of(dst)
    }
    if (isCompatSlot(slot)) {
      for (const [slotFile, shippedRel] of Object.entries(COMPAT_SLOT_ADDONS)) {
        const src = join(slotSrcDir, ...shippedRel.split('/'))
        const dst = join(slotDstDir, ...slotFile.split('/'))
        copyArtifact(src, dst, false)
        files[slotFile] = sha256Of(dst)
      }
    }

    manifest = mergeManifest(manifest, {
      slot,
      version: nodePtyVersion,
      napi: SLOT_NAPI_VERSION,
      nodeHeaders: NODE_RUNTIME_PIN.version,
      entry: { files }
    })
  }

  writeFileSync(join(prebuildsDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  const problems = findSlotProblems(manifest, prebuildsDir, slots)
  if (problems.length > 0) {
    throw new Error(`上游原生槽位校验失败: ${problems.join('; ')}`)
  }

  for (const arch of WINDOWS_ARCHES) {
    const winSrcDir = join(targetsDir, `win32-${arch}`)
    copyArtifact(
      join(winSrcDir, ORCAD_WINDOWS_PROCESS_TREE_FILENAME),
      join(workRoot, '.build/windows-process-tree', arch, ORCAD_WINDOWS_PROCESS_TREE_FILENAME)
    )
    copyArtifact(
      join(winSrcDir, ...ORCAD_WINDOWS_CLI_LAUNCHER_FILENAME.split('/')),
      join(workRoot, '.build/windows-cli-launcher', arch, 'orca.exe')
    )
    copyArtifact(
      join(winSrcDir, ORCAD_WINDOWS_SECURITY_FILENAME),
      join(workRoot, '.build/windows-security', arch, ORCAD_WINDOWS_SECURITY_FILENAME)
    )
    copyArtifact(
      join(winSrcDir, ORCAD_WINDOWS_REGISTRY_FILENAME),
      join(workRoot, '.build/windows-registry', arch, ORCAD_WINDOWS_REGISTRY_FILENAME)
    )
  }

  console.log(
    `[hydrate-upstream-orcad-prebuilds] 已还原 ${slots.length} 个槽位 (${slots.join(', ')}) 及 Windows addon (${WINDOWS_ARCHES.join(', ')})`
  )
}

function main() {
  const { upstreamVersion, upstreamRepo, targetsDir, workRoot } = parseArgs(process.argv.slice(2))
  if (targetsDir) {
    hydrateFromTargetsDir(targetsDir, workRoot)
    return
  }

  const tempDir = mkdtempSync(join(tmpdir(), 'arbiter-upstream-orcad-'))
  try {
    const zipPath = join(tempDir, `Orca-${upstreamVersion}-arm64-mac.zip`)
    const extractDir = join(tempDir, 'extracted')
    const url = `https://github.com/${upstreamRepo}/releases/download/v${upstreamVersion}/Orca-${upstreamVersion}-arm64-mac.zip`
    mkdirSync(extractDir, { recursive: true })
    execFileSync('curl', ['-fsSL', '--retry', '3', '--retry-delay', '2', '-o', zipPath, url], {
      stdio: 'inherit'
    })
    execFileSync('unzip', ['-q', zipPath, `${TARGETS_ARCHIVE_PREFIX}/*`, '-d', extractDir], {
      stdio: 'inherit'
    })
    hydrateFromTargetsDir(join(extractDir, TARGETS_ARCHIVE_PREFIX), workRoot)
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

main()
