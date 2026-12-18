import fs from 'node:fs/promises'
import path from 'node:path'
import type { TaskFolderMemberCheckout } from '../../shared/arbiter/types'
import { runTaskFolderGit } from '../runtime/workspaces/task-folder/task-folder-git'
import { assertContained } from './path-safety'
import { isIgnoredDirectory } from './source-repo-scanner'

async function recoverMember(
  root: string,
  checkoutPath: string
): Promise<TaskFolderMemberCheckout> {
  await assertContained(root, checkoutPath)
  const marker = path.join(checkoutPath, '.git')
  const stat = await fs.lstat(marker)
  let gitdirPath = marker
  let sourcePath: string | undefined
  if (stat.isFile()) {
    const pointer = /^gitdir: (.+)/.exec(await fs.readFile(marker, 'utf8'))?.[1]
    gitdirPath = path.resolve(
      checkoutPath,
      pointer ?? (await runTaskFolderGit(checkoutPath, ['rev-parse', '--git-dir']))
    )
    for (let dir = gitdirPath; dir !== path.dirname(dir); dir = path.dirname(dir)) {
      if (path.basename(dir) === '.git') {
        sourcePath = path.dirname(dir)
        break
      }
    }
  } else if (!stat.isDirectory()) {
    throw new Error(`identity_mismatch: ${marker}`)
  }
  if (!sourcePath) {
    const common = await runTaskFolderGit(checkoutPath, ['rev-parse', '--git-common-dir'])
    const commonDir = path.resolve(checkoutPath, common)
    if (path.basename(commonDir) !== '.git') {
      throw new Error(`identity_mismatch: ${commonDir}`)
    }
    sourcePath = path.dirname(commonDir)
  }
  const branch = await runTaskFolderGit(checkoutPath, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const relativePath = path.relative(root, checkoutPath).split(path.sep).join('/')
  const sourceRel = path.relative(path.dirname(path.dirname(root)), sourcePath)
  const insideProject =
    sourceRel && !path.isAbsolute(sourceRel) && !/^(?:\.\.|\.worktrees)(?:[\\/]|$)/.test(sourceRel)
  return {
    memberId: insideProject ? sourceRel.split(path.sep).join('/') : relativePath,
    displayName: path.basename(sourcePath),
    kind: 'git',
    sourcePath,
    checkoutPath,
    relativePath,
    branch,
    gitdirPath,
    gitMarkerInode: `${stat.dev}:${stat.ino}`,
    branchCreatedByOrca: false
  }
}

export async function scanContainerMembers(root: string): Promise<TaskFolderMemberCheckout[]> {
  const members: TaskFolderMemberCheckout[] = []
  async function visit(dir: string, depth: number): Promise<void> {
    const entries = await fs.readdir(dir, { withFileTypes: true })
    if (entries.some((entry) => entry.name === '.git')) {
      if (!depth || members.length >= 200) {
        throw new Error(`invalid_container: ${dir}`)
      }
      members.push(await recoverMember(root, dir))
      return
    }
    if (depth === 10) {
      return
    }
    for (const entry of entries) {
      if (entry.isDirectory() && !isIgnoredDirectory(entry.name)) {
        await visit(path.join(dir, entry.name), depth + 1)
      }
    }
  }
  await assertContained(path.dirname(path.dirname(root)), root)
  await visit(root, 0)
  return members
}
