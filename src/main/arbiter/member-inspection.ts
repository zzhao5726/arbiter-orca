import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  MountedSubRepoMeta,
  TaskFolderMemberCheckout,
  UnpushedCheckResult
} from '../../shared/arbiter/types'
import { gitExecFileAsync } from '../git/command-runner/git-exec-file'
import { isQuietGitControlFlowExit } from '../git/command-runner/host-routing/git-command-resolution'
import { runTaskFolderGit as git } from '../runtime/workspaces/task-folder/task-folder-git'
import { assertContained } from './path-safety'

function missingGitObject(error: unknown): null {
  if (isQuietGitControlFlowExit(error)) {
    return null
  }
  throw error
}

export async function commitOid(cwd: string, ref: string): Promise<string | null> {
  if (!ref || ref.startsWith('-')) {
    throw new Error(`invalid_ref: ${ref}`)
  }
  return git(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]).catch(missingGitObject)
}

async function countUnpushedCommitsForMember(
  checkoutPath: string,
  meta: MountedSubRepoMeta | undefined,
  defaultBranch: string | undefined
): Promise<UnpushedCheckResult> {
  async function count(
    kind: Exclude<UnpushedCheckResult['unpushedBasisKind'], 'missing'>,
    ref: string | null,
    oid: string
  ): Promise<UnpushedCheckResult> {
    const range = kind === 'upstream' ? '@{u}..HEAD' : `${oid}^{commit}..HEAD`
    const commits = await git(checkoutPath, ['rev-list', '--count', range])
    if (!/^\d+$/.test(commits)) {
      throw new Error(`invalid_commit_count: ${commits}`)
    }
    return {
      unpushedCheckStatus: 'ok',
      unpushedBasisKind: kind,
      unpushedBasisRef: ref,
      unpushedBasisOid: oid,
      unpushedCommits: Number(commits)
    }
  }
  const upstream = await commitOid(checkoutPath, '@{u}')
  if (upstream) {
    return count('upstream', '@{u}', upstream)
  }
  if (meta?.baseOid) {
    if (!/^(?:[a-f\d]{40}|[a-f\d]{64})$/i.test(meta.baseOid)) {
      throw new Error(`invalid_base_oid: ${meta.baseOid}`)
    }
    // 直接探测完整 OID 时，缺失返回静默的 1；加 ^{commit} 会与执行故障同样返回 128。
    const result = await git(checkoutPath, ['cat-file', '-e', meta.baseOid]).catch(missingGitObject)
    if (result !== null) {
      return count('recorded-base-oid', meta.baseBranch ?? null, meta.baseOid)
    }
  }
  for (const [kind, branch] of [
    ['member-base-branch', meta?.baseBranch],
    ['default-base-branch', defaultBranch]
  ] as const) {
    if (!branch) {
      continue
    }
    const refs = [`refs/remotes/origin/${branch}`, `refs/heads/${branch}`]
    if (kind === 'member-base-branch') {
      refs.push(branch)
    }
    for (const ref of refs) {
      const oid = await commitOid(checkoutPath, ref)
      if (oid) {
        return count(kind, ref, oid)
      }
    }
  }
  return {
    unpushedCheckStatus: 'base_ref_missing',
    unpushedBasisKind: 'missing',
    unpushedBasisRef: null,
    unpushedBasisOid: null,
    unpushedCommits: null
  }
}

const ignoredFiles = new Set(['.orca-task-folder.json', '.DS_Store', 'Thumbs.db'])
const ignoredDirectories = new Set(['.idea', '.openidea'])

export async function fileStamp(file: string): Promise<string> {
  const stat = await fs.lstat(file, { bigint: true })
  return `${stat.dev}:${stat.ino}:${stat.size}:${stat.ctimeNs}:${stat.mtimeNs}`
}

export async function containerInventory(root: string, members: TaskFolderMemberCheckout[]) {
  const checkouts = new Set(members.map((m) => m.checkoutPath))
  const files: { relative: string; stamp: string }[] = []
  const directories: string[] = []
  const leftoverFiles: string[] = []
  let unregisteredRepository: string | undefined
  async function visit(parent: string, skip: boolean): Promise<void> {
    const entries = await fs.readdir(parent, { withFileTypes: true })
    if (parent !== root && !skip && !entries.length) {
      leftoverFiles.push(path.relative(root, parent))
    }
    for (const entry of entries) {
      const file = path.join(parent, entry.name)
      if (checkouts.has(file)) {
        continue
      }
      const relative = path.relative(root, file)
      if (entry.name.toLowerCase() === '.git') {
        unregisteredRepository = parent
        leftoverFiles.push(relative)
        continue
      }
      if (entry.isDirectory()) {
        await visit(file, skip || (parent === root && ignoredDirectories.has(entry.name)))
        directories.push(relative)
      } else {
        const ignore = skip || (parent === root && entry.isFile() && ignoredFiles.has(entry.name))
        if (!ignore) {
          leftoverFiles.push(relative)
        }
        files.push({ relative, stamp: await fileStamp(file) })
      }
    }
  }
  await assertContained(path.dirname(path.dirname(root)), root)
  const stat = await fs.lstat(root)
  const identity = `${stat.dev}:${stat.ino}`
  await visit(root, false)
  files.sort((a, b) => (a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0))
  return {
    identity,
    files,
    directories,
    leftoverFiles: leftoverFiles.sort(),
    unregisteredRepository
  }
}

export async function removeInventory(
  root: string,
  inventory: Awaited<ReturnType<typeof containerInventory>>
) {
  // 仅删除预检枚举的文件；新增内容让 rmdir 失败，绝不递归删除整个容器。
  await assertContained(path.dirname(path.dirname(root)), root)
  const stat = await fs.lstat(root)
  if (`${stat.dev}:${stat.ino}` !== inventory.identity) {
    throw new Error('identity_mismatch')
  }
  for (const { relative, stamp } of inventory.files) {
    const file = path.join(root, relative)
    const parent = path.dirname(file)
    if (parent !== root) {
      await assertContained(root, parent)
    }
    if ((await fileStamp(file)) !== stamp) {
      throw new Error('precheck_stale')
    }
    await fs.unlink(file)
  }
  for (const relative of inventory.directories) {
    const dir = path.join(root, relative)
    await assertContained(root, dir)
    await fs.rmdir(dir)
  }
  await fs.rmdir(root)
}

export function digest(value: unknown): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`
}

export async function inspectMember(
  member: TaskFolderMemberCheckout,
  meta: MountedSubRepoMeta | undefined,
  defaultBranch: string | undefined
) {
  const { checkoutPath, memberId } = member
  const [headOid, checkedOutBranch, status, basis] = await Promise.all([
    git(checkoutPath, ['rev-parse', '--verify', 'HEAD']),
    git(checkoutPath, ['rev-parse', '--abbrev-ref', 'HEAD']),
    gitExecFileAsync(['status', '--porcelain', '-z', '-uall', '--no-renames'], {
      cwd: checkoutPath
    }),
    countUnpushedCommitsForMember(checkoutPath, meta, defaultBranch)
  ])
  const dirtyFiles: string[] = []
  const untrackedFiles: string[] = []
  const stamps: string[] = []
  for (const entry of status.stdout.split('\0')) {
    if (!entry) {
      continue
    }
    const file = entry.slice(3)
    if (entry.startsWith('?? ')) {
      untrackedFiles.push(file)
    } else {
      dirtyFiles.push(file)
    }
    // 同一文件连续编辑时 porcelain 状态码不变。
    stamps.push(
      await fileStamp(path.join(checkoutPath, file)).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') {
          return 'deleted'
        }
        throw error
      })
    )
  }
  const staged = dirtyFiles.length
    ? await git(checkoutPath, ['diff', '--cached', '--raw', '--no-abbrev', '--no-renames', '-z'])
    : ''
  const upstreamRef =
    basis.unpushedBasisKind === 'upstream'
      ? await git(checkoutPath, ['rev-parse', '--symbolic-full-name', '@{u}'])
      : null
  const vector = {
    checkoutPath,
    headOid,
    checkedOutBranch,
    upstreamRef,
    ...basis,
    statusPorcelainHash: digest([status.stdout, stamps, staged]),
    gitdirPath: member.gitdirPath,
    gitMarkerInode: member.gitMarkerInode,
    branch: member.branch,
    created: member.branchCreatedByOrca === true,
    defaultBranch,
    baseBranch: meta?.baseBranch,
    branchOrigin: meta?.branchOrigin
  }
  return {
    member,
    meta,
    defaultBranch,
    vector,
    item: { memberId, checkoutPath, dirtyFiles, untrackedFiles, leftoverFiles: [], ...basis }
  }
}
