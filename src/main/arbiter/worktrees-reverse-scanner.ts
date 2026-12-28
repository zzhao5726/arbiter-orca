import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { resolveEffectivePrimaryRepo } from '../../shared/arbiter/primary-repo'
import type {
  ArbiterAggregateProject,
  ArbiterWorkspaceExt,
  MountedSubRepoMeta
} from '../../shared/arbiter/types'
import { normalizeRuntimePathForLocalPlatform } from '../../shared/file-access/cross-platform-path'
import { stripWin32LongPathPrefix } from '../../shared/file-access/windows-path-access'
import { getProjectHostSetupWorktreeMeta } from '../../shared/project/host-setup/project-host-setup-lookup'
import type { Repo } from '../../shared/repository/repo-types'
import {
  getFolderWorkspaceInstanceId,
  getFolderWorkspaceInstanceIdentity,
  isFolderWorkspaceIdForRepo
} from '../workspaces/catalog/folder-workspace-model'
import {
  hostWorktreeTargetForRepo,
  readAllWorktreeMetaForHost
} from '../persistence/host-qualified-worktree-meta'
import { getArbiterStore } from './arbiter-workspace-store'
import { cleanupPendingContainer } from './container-ops'
import type { ArbiterContext } from './ipc-handlers'
import { containerInventory, removeInventory } from './member-inspection'
import { assertContained } from './path-safety'
import { withWorktreeMutex } from './worktree-mutex'
import { scanContainerMembers } from './container-discovery'

const manifestName = '.orca-task-folder.json'
const ignoredFiles = new Set([manifestName, '.DS_Store', 'Thumbs.db'])
const ignoredFolders = new Set(['.idea', '.openidea'])

function pathKey(value: string): string {
  const absolute = path.resolve(stripWin32LongPathPrefix(value))
  return normalizeRuntimePathForLocalPlatform(absolute, process.platform)
}

function missingOnly(error: NodeJS.ErrnoException): undefined {
  if (error.code !== 'ENOENT') {
    throw error
  }
  return undefined
}

async function readManagedId(root: string): Promise<string | undefined> {
  const file = path.join(root, manifestName)
  const stat = await fs.lstat(file).catch(missingOnly)
  if (!stat?.isFile()) {
    return undefined
  }
  const contents = await fs.readFile(file, 'utf8')
  try {
    const record: { id?: unknown; projectId?: unknown } | null = JSON.parse(contents)
    if (
      typeof record?.id === 'string' &&
      record.id &&
      typeof record.projectId === 'string' &&
      record.projectId
    ) {
      return record.id
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) {
      throw error
    }
  }
  return undefined
}

async function removeOrphan(root: string): Promise<boolean> {
  const entries = await fs.readdir(root, { withFileTypes: true })
  if (
    entries.some(
      (entry) =>
        !(entry.isFile() && ignoredFiles.has(entry.name)) &&
        !(entry.isDirectory() && ignoredFolders.has(entry.name))
    )
  ) {
    return false
  }
  const inventory = await containerInventory(root, [])
  if (inventory.leftoverFiles.length) {
    return false
  }
  await removeInventory(root, inventory)
  return true
}

export async function syncWorktreeContainers(
  ctx: ArbiterContext,
  repo: Repo,
  project: ArbiterAggregateProject
): Promise<{ recoveredCount: number; cleanedEmptyCount: number }> {
  const base = path.join(project.rootPath, '.worktrees')
  await assertContained(project.rootPath, base)
  const entries = await fs.readdir(base, { withFileTypes: true }).catch(missingOnly)
  const sidecar = getArbiterStore()
  const metadata = readAllWorktreeMetaForHost(ctx.store, 'local')
  const byRoot = new Map<string, string>()
  for (const [id, meta] of Object.entries(metadata)) {
    if (meta.taskFolderRoot) {
      byRoot.set(pathKey(meta.taskFolderRoot), id)
    }
  }
  for (const ext of Object.values(sidecar.getSnapshot().workspaces)) {
    if (ext.repoId === repo.id && ext.kind === 'physical' && ext.containerName) {
      const root = pathKey(path.join(base, ext.containerName))
      if (!byRoot.has(root)) {
        byRoot.set(root, ext.worktreeId)
      }
    }
  }
  let recoveredCount = 0
  let cleanedEmptyCount = 0
  for (const entry of entries ?? []) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) {
      continue
    }
    const root = path.resolve(base, entry.name)
    const existingId = byRoot.get(pathKey(root))
    if (existingId && !isFolderWorkspaceIdForRepo(repo, existingId)) {
      continue
    }
    const worktreeId = existingId ?? getFolderWorkspaceInstanceId(repo, randomUUID())
    await withWorktreeMutex('local', worktreeId, async () => {
      const meta = metadata[worktreeId]
      const ext = sidecar.getSnapshot().workspaces[worktreeId]
      if (
        (meta?.taskFolderRoot && pathKey(meta.taskFolderRoot) !== pathKey(root)) ||
        (ext && (ext.kind !== 'physical' || ext.repoId !== repo.id))
      ) {
        throw new Error(`identity_mismatch: ${root}`)
      }
      const scanned = await scanContainerMembers(root)
      const prior = meta?.taskFolderMembers ?? []
      const manifestId = meta?.taskFolderId ?? (await readManagedId(root))
      if (!existingId && !manifestId && !scanned.length) {
        if (await removeOrphan(root)) {
          cleanedEmptyCount++
        }
        return
      }

      // 即使旧检出暂时消失也保留指纹，避免下一次扫描采信同路径的替换目录。
      const members = [...prior]
      const hub = project.specHub
      const hubName = hub && (hub.repoName || path.basename(hub.path))
      const subRepoMeta = new Map<string, MountedSubRepoMeta>(
        Object.entries(ext?.subRepoMeta ?? {})
      )
      for (const member of scanned) {
        const key = pathKey(member.checkoutPath)
        const index = members.findIndex((old) => pathKey(old.checkoutPath) === key)
        if (index !== -1) {
          const old = members[index]!
          if (
            (old.gitdirPath && old.gitdirPath !== member.gitdirPath) ||
            (old.gitMarkerInode && old.gitMarkerInode !== member.gitMarkerInode) ||
            pathKey(old.sourcePath) !== pathKey(member.sourcePath)
          ) {
            continue
          }
          const recovering = !old.gitdirPath || !old.gitMarkerInode
          // 指纹完整时保留自建分支名，避免删除资格转移到当前分支。
          if (old.branchCreatedByOrca && !recovering) {
            continue
          }
          members[index] = {
            ...old,
            branch: member.branch,
            gitdirPath: member.gitdirPath,
            gitMarkerInode: member.gitMarkerInode,
            branchCreatedByOrca: false
          }
          if (!recovering) {
            continue
          }
          delete members[index].gitMarkerIdentityOrigin
          const previous = subRepoMeta.get(old.memberId)
          if (previous) {
            subRepoMeta.set(old.memberId, {
              ...previous,
              branchOrigin: 'recovered',
              identityOrigin: 'recovered'
            })
          }
          continue
        }
        if (hub && hubName && pathKey(hub.path) === pathKey(member.sourcePath)) {
          member.memberId = hubName
        }
        if (members.some((old) => old.memberId === member.memberId)) {
          throw new Error(`identity_mismatch: ${member.checkoutPath}`)
        }
        members.push(member)
      }
      for (const member of members) {
        const previous = subRepoMeta.get(member.memberId)
        const isSpecHub =
          !!hub &&
          (pathKey(hub.path) === pathKey(member.sourcePath) ||
            path.basename(member.sourcePath) === hubName)
        subRepoMeta.set(member.memberId, {
          branchOrigin: 'recovered',
          identityOrigin: 'recovered',
          ...previous,
          isSpecHub: previous?.isSpecHub ?? isSpecHub
        })
      }
      const nextSubRepoMeta = Object.fromEntries(subRepoMeta)
      const primaryRepo = resolveEffectivePrimaryRepo(
        members,
        nextSubRepoMeta,
        ext?.primaryRepo
      )?.memberId
      const next: ArbiterWorkspaceExt = {
        ...ext,
        repoId: repo.id,
        worktreeId,
        kind: 'physical',
        isDefault: false,
        containerName: entry.name,
        executionHostId: 'local',
        emptyCleanupState: members.length ? 'active' : (ext?.emptyCleanupState ?? 'active'),
        subRepoMeta: nextSubRepoMeta
      }
      if (primaryRepo) {
        next.primaryRepo = primaryRepo
      } else {
        delete next.primaryRepo
      }
      if (
        !meta?.taskFolderId ||
        meta.taskFolderRoot !== root ||
        !isDeepStrictEqual(meta.taskFolderMembers, members)
      ) {
        const now = Date.now()
        ctx.store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), {
          ...(!meta ? getProjectHostSetupWorktreeMeta(ctx.store.getProjectHostSetups(), repo) : {}),
          instanceId: meta?.instanceId ?? getFolderWorkspaceInstanceIdentity(repo, worktreeId),
          displayName: meta?.displayName ?? entry.name,
          createdAt: meta?.createdAt ?? now,
          lastActivityAt: meta?.lastActivityAt ?? now,
          taskFolderId: manifestId ?? randomUUID(),
          taskFolderRoot: root,
          taskFolderMembers: members
        })
      }
      if (!isDeepStrictEqual(next, ext)) {
        await sidecar.update((draft) => {
          draft.workspaces[worktreeId] = next
        })
      }
      if (next.emptyCleanupState === 'pending_cleanup') {
        if (await cleanupPendingContainer(ctx, worktreeId)) {
          cleanedEmptyCount++
        }
      } else if (!existingId) {
        recoveredCount++
      }
    }).catch((error) => console.warn('[arbiter] container recovery failed', root, error))
  }
  return { recoveredCount, cleanedEmptyCount }
}
