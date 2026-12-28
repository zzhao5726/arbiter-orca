import { randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { ArbiterParams, ArbiterResults } from '../../shared/arbiter/ipc-contract'
import type {
  ArbiterAggregateProject,
  ArbiterWorkspaceExt,
  TaskFolderMemberCheckout
} from '../../shared/arbiter/types'
import { mapWithConcurrencyUntilFailure } from '../../shared/concurrency/map-with-concurrency'
import { resolveEffectivePrimaryRepo } from '../../shared/arbiter/primary-repo'
import { getRepoExecutionHostId } from '../../shared/execution-host/execution-host'
import { getProjectHostSetupWorktreeMeta } from '../../shared/project/host-setup/project-host-setup-lookup'
import type { Repo } from '../../shared/repository/repo-types'
import { getFolderWorkspaceInstanceId } from '../workspaces/catalog/folder-workspace-model'
import { hostWorktreeTargetForRepo } from '../persistence/host-qualified-worktree-meta'
import { runTaskFolderGit as git } from '../runtime/workspaces/task-folder/task-folder-git'
import { getArbiterStore } from './arbiter-workspace-store'
import type { ArbiterContext } from './ipc-handlers'
import { assertContained, assertContainerAvailable } from './path-safety'
import { removeMember } from './unmount-guard'
import { memberIdentity, physicalWorkspace } from './workspace-identity'
import { type Workspace, persist } from './container-state'
import { type Selection, planMembers, preflight, prepareCheckout } from './checkout-plan'

async function checkoutIdentity(
  root: string,
  { sourcePath, checkoutPath }: TaskFolderMemberCheckout,
  directory: { dev: bigint; ino: bigint }
) {
  const identity = await memberIdentity(root, checkoutPath)
  const marker = path.join(checkoutPath, '.git')
  const [common, linkedCommon] = await Promise.all([
    git(sourcePath, ['rev-parse', '--git-common-dir']),
    git(checkoutPath, ['rev-parse', '--git-common-dir'])
  ])
  const admin = await fs.realpath(identity.gitdirPath)
  const sourceGit = await fs.realpath(path.resolve(sourcePath, common))
  if (
    !(await fs.lstat(marker)).isFile() ||
    path.relative(sourceGit, await fs.realpath(path.resolve(checkoutPath, linkedCommon))) !== '' ||
    path.relative(path.join(sourceGit, 'worktrees'), path.dirname(admin)) !== ''
  ) {
    throw new Error('identity_mismatch')
  }
  const backlink = (await fs.readFile(path.join(admin, 'gitdir'), 'utf8')).trimEnd()
  const current = await fs.lstat(checkoutPath, { bigint: true })
  if (
    !current.isDirectory() ||
    current.dev !== directory.dev ||
    current.ino !== directory.ino ||
    path.relative(await fs.realpath(marker), await fs.realpath(path.resolve(admin, backlink))) !==
      ''
  ) {
    throw new Error('identity_mismatch')
  }
  return identity
}

async function mount(
  ctx: ArbiterContext,
  repo: Repo,
  project: ArbiterAggregateProject,
  params: Selection,
  workspace: Workspace
) {
  const { ext, members, root } = workspace
  const creating = 'name' in params
  const plans = planMembers(
    project,
    params,
    ext.changeSlug || path.basename(root),
    ext.changeId,
    ext.branchNaming
  )
  const planned = await preflight(project, workspace, plans)
  const requestedPrimary = 'name' in params ? params.primaryRepo : undefined
  if (
    requestedPrimary &&
    !planned.some(({ item }) => !item.isSpecHub && item.relPath === requestedPrimary)
  ) {
    throw new Error(`invalid_primary_repo: ${requestedPrimary}`)
  }
  if (!creating && !planned.length) {
    throw new Error('no_repos_selected')
  }
  const prepared = await mapWithConcurrencyUntilFailure(planned, 8, prepareCheckout)
  const added: TaskFolderMemberCheckout[] = []
  let pendingDirectory: { dev: bigint; ino: bigint } | undefined
  const subRepoMeta = { ...ext.subRepoMeta }
  let createdRoot = false
  let saving = false
  try {
    if (creating) {
      await fs.mkdir(path.dirname(root), { recursive: true })
      await assertContainerAvailable(project, path.basename(root))
      await fs.mkdir(root)
      createdRoot = true
    }
    for (const { source, mountRelPath, branch, remote, baseOid, meta } of prepared) {
      const { absPath: sourcePath, relPath } = source
      const checkoutPath = path.join(root, mountRelPath)
      await assertContained(project.rootPath, root)
      await assertContained(root, checkoutPath)
      const created = meta.branchOrigin === 'created'
      const args = created
        ? ['--no-track', '-b', branch, '--', checkoutPath, baseOid]
        : remote
          ? ['--track', '-b', branch, '--', checkoutPath, remote]
          : ['--', checkoutPath, branch]
      // 独占本轮新目录，避免 Git 接管预检后出现的用户空目录。
      await fs.mkdir(checkoutPath)
      try {
        pendingDirectory = await fs.lstat(checkoutPath, { bigint: true })
        await git(sourcePath, ['worktree', 'add', ...args])
      } catch (error) {
        await fs.rmdir(checkoutPath).catch((cause: NodeJS.ErrnoException) => {
          if (cause.code !== 'ENOENT') {
            throw new AggregateError([error, cause], 'checkout_preserved', { cause: error })
          }
        })
        throw error
      }
      const member: TaskFolderMemberCheckout = {
        memberId: relPath,
        displayName: source.name,
        kind: 'git',
        sourcePath,
        relativePath: mountRelPath,
        checkoutPath,
        branch,
        branchCreatedByOrca: created,
        attachedDynamically: !creating,
        gitMarkerIdentityOrigin: 'creation'
      }
      added.push(member)
      Object.assign(member, await checkoutIdentity(root, member, pendingDirectory))
      pendingDirectory = undefined
      Object.defineProperty(subRepoMeta, relPath, {
        value: meta,
        enumerable: true,
        configurable: true
      })
    }
    saving = true
    const nextMembers = [...members, ...added]
    const primaryRepo = resolveEffectivePrimaryRepo(
      nextMembers,
      subRepoMeta,
      creating ? requestedPrimary : ext.primaryRepo
    )?.memberId
    const nextExt: ArbiterWorkspaceExt = {
      ...ext,
      ...(creating ? { createdWithZeroRepos: !added.length } : {}),
      subRepoMeta,
      emptyCleanupState: 'active'
    }
    if (primaryRepo) {
      nextExt.primaryRepo = primaryRepo
    } else {
      delete nextExt.primaryRepo
    }
    const worktree = await persist(ctx, repo, {
      ...workspace,
      members: nextMembers,
      ext: nextExt
    })
    return { worktree, attachedPaths: added.map((m) => m.checkoutPath) }
  } catch (error) {
    const failures: unknown[] = []
    if (saving) {
      try {
        const target = hostWorktreeTargetForRepo(ext.worktreeId, repo)
        if (creating) {
          ctx.store.removeWorktreeMeta(target)
        } else {
          ctx.store.setWorktreeMeta(target, { taskFolderMembers: members })
        }
        await getArbiterStore().update((draft) => {
          if (creating) {
            delete draft.workspaces[ext.worktreeId]
          } else {
            draft.workspaces[ext.worktreeId] = ext
          }
        })
      } catch (cause) {
        failures.push(cause)
      }
    }
    for (const [index, member] of [...added.entries()].toReversed()) {
      const { source, meta, expectedHead } = prepared[index]
      try {
        if (!member.gitdirPath && pendingDirectory) {
          Object.assign(member, await checkoutIdentity(root, member, pendingDirectory))
        }
        await removeMember(root, member, meta, source.defaultBranch, expectedHead, true, false)
      } catch (cause) {
        failures.push(cause)
      }
    }
    if (createdRoot) {
      try {
        await assertContained(project.rootPath, root)
        await fs.rmdir(root)
      } catch (cause) {
        failures.push(cause)
      }
    }
    if (failures.length) {
      throw new AggregateError([error, ...failures], 'mount_rollback_failed', { cause: error })
    }
    throw error
  }
}

export async function createPhysicalWorkspace(
  ctx: ArbiterContext,
  repo: Repo,
  project: ArbiterAggregateProject,
  params: ArbiterParams['createPhysicalWorkspace']
): Promise<ArbiterResults['createPhysicalWorkspace']> {
  const displayName = params.name.trim()
  if (!displayName) {
    throw new Error('invalid_container_name: ')
  }
  const changeSlug = params.changeSlug?.trim() || undefined
  const changeId = params.changeId?.trim() || undefined
  const dirName = changeSlug ?? displayName
  await assertContainerAvailable(project, dirName)
  const root = path.join(project.rootPath, '.worktrees', dirName)
  const codeRepoTemplate = params.branchNaming?.codeRepoTemplate?.trim() || undefined
  const specHubTemplate = params.branchNaming?.specHubTemplate?.trim() || undefined
  const branchNaming =
    codeRepoTemplate || specHubTemplate
      ? {
          ...(codeRepoTemplate ? { codeRepoTemplate } : {}),
          ...(specHubTemplate ? { specHubTemplate } : {})
        }
      : undefined
  const instanceId = randomUUID()
  const worktreeId = getFolderWorkspaceInstanceId(repo, instanceId)
  const ext: ArbiterWorkspaceExt = {
    repoId: repo.id,
    worktreeId,
    kind: 'physical',
    isDefault: false,
    containerName: dirName,
    changeSlug,
    changeId,
    ...(branchNaming ? { branchNaming } : {}),
    emptyCleanupState: 'active',
    executionHostId: getRepoExecutionHostId(repo),
    subRepoMeta: {}
  }
  const meta: Workspace['meta'] = {
    ...getProjectHostSetupWorktreeMeta(ctx.store.getProjectHostSetups(), repo),
    instanceId,
    displayName,
    displayNameIsPinned: true,
    taskFolderId: randomUUID(),
    createdAt: Date.now()
  }
  const { worktree } = await mount(ctx, repo, project, params, { root, members: [], ext, meta })
  return { worktree }
}

export async function attachSubRepos(
  ctx: ArbiterContext,
  repo: Repo,
  project: ArbiterAggregateProject,
  params: ArbiterParams['attachSubRepos']
): Promise<ArbiterResults['attachSubRepos']> {
  const workspace = await physicalWorkspace(ctx, repo, project, params.worktreeId)
  return mount(ctx, repo, project, params, workspace)
}

export async function setPrimaryRepo(
  ctx: ArbiterContext,
  repo: Repo,
  project: ArbiterAggregateProject,
  params: ArbiterParams['setPrimaryRepo']
): Promise<ArbiterResults['setPrimaryRepo']> {
  const { ext, members } = await physicalWorkspace(ctx, repo, project, params.worktreeId)
  const target = members.find(
    (member) => member.memberId === params.memberId && !ext.subRepoMeta[member.memberId]?.isSpecHub
  )
  if (!target) {
    throw new Error(`invalid_primary_repo: ${params.memberId}`)
  }
  const updated: ArbiterWorkspaceExt = { ...ext, primaryRepo: target.memberId }
  await getArbiterStore().update((draft) => {
    draft.workspaces[ext.worktreeId] = updated
  })
  return { workspace: updated }
}

export { previewBranchNames } from './checkout-plan'
export {
  cleanupPendingContainer,
  detachSubRepo,
  removePhysicalContainer
} from './container-removal'
