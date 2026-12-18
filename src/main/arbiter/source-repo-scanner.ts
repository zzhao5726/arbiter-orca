import { lstat, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import path from 'node:path'
import { getDomainGroup } from '../../shared/arbiter/domain-group'
import type { DiscoveredSourceRepo } from '../../shared/arbiter/types'
import { mapWithConcurrency } from '../../shared/concurrency/map-with-concurrency'
import { normalizeRuntimePathForComparison } from '../../shared/file-access/cross-platform-path'
import { stripWin32LongPathPrefix } from '../../shared/file-access/windows-path-access'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'

const MAX_SCAN_DEPTH = 10
const MAX_REPOS = 2000
const IGNORED = new Set([
  'node_modules',
  'target',
  'dist',
  'build',
  'out',
  'vendor',
  '__pycache__',
  'venv'
])
const PROTECTED = new Set([
  'desktop',
  'documents',
  'downloads',
  'library',
  'pictures',
  'movies',
  'music'
])

export function isIgnoredDirectory(name: string): boolean {
  return name.startsWith('.') || IGNORED.has(name.toLowerCase())
}

function comparisonKey(value: string): string {
  const key = normalizeRuntimePathForComparison(stripWin32LongPathPrefix(value))
  return process.platform === 'darwin' ? key.toLowerCase() : key
}

function assertScanRoot(root: string, home: string): void {
  const base = comparisonKey(home)
  const key = comparisonKey(root)
  const first = key.startsWith(`${base}/`) ? key.slice(base.length + 1).split('/')[0] : ''
  if (key === base || PROTECTED.has(first.toLowerCase())) {
    throw new Error(`protected_directory: ${root}`)
  }
}

async function probeDefaultBranch(cwd: string, signal: AbortSignal): Promise<string> {
  const git = async (...args: string[]): Promise<string> => {
    if (signal.aborted) {
      return ''
    }
    const result = await gitExecFileAsync(args, { cwd, signal, timeout: 3000 }).catch(() => null)
    return result?.stdout.trim() ?? ''
  }
  const origin = await git('symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD')
  const prefix = 'refs/remotes/origin/'
  if (origin.startsWith(prefix) && origin.length > prefix.length) {
    return origin.slice(prefix.length)
  }
  const local = await git(
    'for-each-ref',
    '--format=%(refname)',
    'refs/heads/master',
    'refs/heads/main'
  )
  const refs = local.split(/\r?\n/)
  if (refs.includes('refs/heads/master')) {
    return 'master'
  }
  if (refs.includes('refs/heads/main')) {
    return 'main'
  }
  const head = await git('symbolic-ref', '--quiet', 'HEAD')
  return head.startsWith('refs/heads/') ? head.slice('refs/heads/'.length) : 'main'
}

export async function scanSourceRepos(
  rootPath: string,
  previous: DiscoveredSourceRepo[] = []
): Promise<DiscoveredSourceRepo[]> {
  const signal = AbortSignal.timeout(15_000)
  const root = path.resolve(stripWin32LongPathPrefix(rootPath))
  const home = path.resolve(stripWin32LongPathPrefix(homedir()))
  assertScanRoot(root, home)
  const [canonicalRoot, canonicalHome] = await Promise.all([realpath(root), realpath(home)])
  assertScanRoot(canonicalRoot, canonicalHome)
  if (!(await lstat(root)).isDirectory()) {
    throw new Error(`unsafe_directory: ${root}`)
  }

  const cached = new Map(previous.map((repo) => [repo.relPath, repo.defaultBranch]))
  const repos: DiscoveredSourceRepo[] = []
  const homeKey = comparisonKey(path.resolve(root, path.relative(canonicalRoot, canonicalHome)))
  async function visit(dir: string, depth: number): Promise<void> {
    if (signal.aborted || repos.length >= MAX_REPOS) {
      return
    }
    const marker = await lstat(path.join(dir, '.git')).catch((error: NodeJS.ErrnoException) =>
      error.code === 'ENOENT' ? null : undefined
    )
    if (marker !== null) {
      if (depth && marker?.isDirectory()) {
        const relPath = path.relative(root, dir).split(path.sep).join('/')
        repos.push({
          relPath,
          name: path.basename(dir),
          absPath: dir,
          domainGroup: getDomainGroup(relPath),
          defaultBranch: cached.get(relPath) ?? ''
        })
      }
      return
    }
    if (depth >= MAX_SCAN_DEPTH) {
      return
    }
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (signal.aborted || repos.length >= MAX_REPOS) {
        break
      }
      if (entry.isSymbolicLink() || !entry.isDirectory() || isIgnoredDirectory(entry.name)) {
        continue
      }
      const child = path.join(dir, entry.name)
      if (comparisonKey(child) === homeKey) {
        continue
      }
      await visit(child, depth + 1)
    }
  }
  await visit(root, 0)
  return mapWithConcurrency(repos, 8, async (repo) => ({
    ...repo,
    defaultBranch: repo.defaultBranch || (await probeDefaultBranch(repo.absPath, signal))
  }))
}
