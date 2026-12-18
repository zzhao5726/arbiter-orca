import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { ArbiterUpdateProjectConfigParams } from '../../shared/arbiter/rpc-params'
import type { ArbiterSnapshot } from '../../shared/arbiter/types'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { isENOENT } from '../filesystem/local-file-io/filesystem-path-containment'
import { AtomicSnapshotWriter } from '../persistence/atomic-snapshot-writer'
import { withWorktreeMutex } from './worktree-mutex'

const snapshotSchema = lazyZodSchema(() => {
  const config = ArbiterUpdateProjectConfigParams.shape
  const id = z.string().min(1)
  const absolutePath = z.string().refine((value) => isAbsolute(value) && !value.includes('\0'))
  const project = z.looseObject({
    repoId: id,
    executionHostId: config.executionHostId,
    rootPath: absolutePath,
    specHub: config.specHub.unwrap().unwrap().extend({ path: absolutePath }).nullish(),
    branchNaming: config.branchNaming.unwrap(),
    repoBaseBranches: config.repoBaseBranches.unwrap(),
    discoveredRepos: z.array(
      z.looseObject({
        relPath: id,
        name: id,
        absPath: absolutePath,
        domainGroup: z.string(),
        defaultBranch: z.string()
      })
    ),
    lastScannedAt: z.number().optional()
  })
  const member = z.looseObject({
    isSpecHub: z.boolean(),
    baseBranch: z.string().optional(),
    baseOid: z.string().optional(),
    baseOrigin: z.string().optional(),
    branchOrigin: z.enum(['created', 'reused-local', 'reused-remote', 'recovered']),
    identityOrigin: z.enum(['creation', 'recovered'])
  })
  const workspace = z.looseObject({
    repoId: id,
    worktreeId: id,
    executionHostId: config.executionHostId,
    kind: z.enum(['virtual', 'physical']),
    isDefault: z.boolean(),
    containerName: id.optional(),
    createdWithZeroRepos: z.boolean().optional(),
    emptyCleanupState: z.enum(['active', 'pending_cleanup']).optional(),
    changeSlug: z.string().optional(),
    changeId: z.string().optional(),
    branchNaming: z
      .looseObject({
        codeRepoTemplate: z.string().optional(),
        specHubTemplate: z.string().optional()
      })
      .optional(),
    subRepoMeta: z.record(id, member).default(() => ({}))
  })
  return z.looseObject({
    schemaVersion: z.literal(1),
    featureFlags: z.looseObject({
      sidebarEnabled: z.boolean(),
      disableImplicitSymlinks: z.boolean()
    }),
    projects: z
      .record(id, project)
      .refine((rows) => Object.entries(rows).every(([key, row]) => key === row.repoId)),
    workspaces: z
      .record(id, workspace)
      .refine((rows) => Object.entries(rows).every(([key, row]) => key === row.worktreeId))
  })
})

function emptySnapshot(sidebarEnabled: boolean): ArbiterSnapshot {
  return {
    schemaVersion: 1,
    featureFlags: { sidebarEnabled, disableImplicitSymlinks: true },
    projects: {},
    workspaces: {}
  }
}

async function readSnapshot(file: string): Promise<ArbiterSnapshot> {
  let json: string
  try {
    json = await readFile(file, 'utf8')
  } catch (error) {
    if (!isENOENT(error)) {
      throw error
    }
    return emptySnapshot(true)
  }
  return snapshotSchema.parse(JSON.parse(json))
}

class ArbiterWorkspaceStore {
  private readonly writer?: AtomicSnapshotWriter

  constructor(
    readonly file: string | null,
    private snapshot: ArbiterSnapshot,
    private readonly loadError?: Error
  ) {
    if (file) {
      this.writer = new AtomicSnapshotWriter(() => file, { fileMode: 0o600, skipUnchanged: true })
    }
  }

  getSnapshot(): ArbiterSnapshot {
    return this.snapshot
  }

  assertAvailable(): void {
    if (this.loadError) {
      throw this.loadError
    }
  }

  async update(mutate: (draft: ArbiterSnapshot) => void): Promise<void> {
    this.assertAvailable()
    const { file, writer } = this
    if (!file || !writer) {
      throw new Error('尚未加载工作区配置')
    }
    return withWorktreeMutex('sidecar', file, async () => {
      const draft = structuredClone(this.snapshot)
      mutate(draft)
      await writer.write(() => JSON.stringify(draft))
      this.snapshot = draft
    })
  }
}

let store = new ArbiterWorkspaceStore(null, emptySnapshot(false))

export async function loadArbiterStore(profileDirectory: string): Promise<void> {
  const file = join(profileDirectory, 'orca-arbiter-workspaces.json')
  try {
    store = new ArbiterWorkspaceStore(file, await readSnapshot(file))
  } catch (cause) {
    const error = new Error(`工作区配置读取失败，已停用 Arbiter，请修复文件后重启：${file}`, {
      cause
    })
    console.error(error)
    store = new ArbiterWorkspaceStore(file, emptySnapshot(false), error)
  }
}

export function getArbiterStore(): ArbiterWorkspaceStore {
  return store
}

export function assertArbiterRename(
  target: { id: string; hostId: string },
  displayName?: string
): void {
  if (target.hostId !== 'local' || displayName === undefined || displayName === '默认') {
    return
  }
  if (getArbiterStore().getSnapshot().workspaces[target.id]?.isDefault) {
    throw new Error('默认虚拟空间不可重命名')
  }
}
