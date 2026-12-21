import { z } from 'zod'
import { parseExecutionHostId, type ExecutionHostId } from '../execution-host/execution-host'
import { lazyZodSchema } from '../schema/lazy-zod-schema'

const host = lazyZodSchema(() =>
  z.strictObject({
    executionHostId: z
      .custom<ExecutionHostId>(
        (value) => typeof value === 'string' && parseExecutionHostId(value)?.id === value
      )
      .optional()
  })
)
const projectParams = () => host.extend({ repoId: z.string().min(1) })
const project = lazyZodSchema(projectParams)
const workspace = lazyZodSchema(() => host.extend({ worktreeId: z.string().min(1) }))
const member = lazyZodSchema(() => workspace.extend({ memberCheckoutPath: z.string().min(1) }))
const branchMap = lazyZodSchema(() => z.record(z.string().min(1), z.string().min(1)))
const selection = lazyZodSchema(() =>
  z.object({
    selectedRelPaths: z.array(z.string().min(1)),
    includeSpecHub: z.boolean().optional(),
    memberBaseBranches: branchMap.optional(),
    memberBranchOverrides: branchMap.optional()
  })
)
const workspaceBranchNaming = lazyZodSchema(() =>
  z.strictObject({
    codeRepoTemplate: z.string().optional(),
    specHubTemplate: z.string().optional()
  })
)
const creation = lazyZodSchema(() =>
  project.extend({
    ...selection.shape,
    changeSlug: z.string().optional(),
    changeId: z.string().optional(),
    branchNaming: workspaceBranchNaming.optional()
  })
)
const confirmation = lazyZodSchema(() =>
  z.object({
    precheckDigest: z.string().min(1),
    force: z.boolean().optional(),
    deleteBranch: z.boolean().optional()
  })
)

// 目录生成器按具名导出的 Schema 对象身份匹配 RPC 注册项。
export const ArbiterGetSnapshotParams = host
export const ArbiterUpdateGlobalConfigParams = lazyZodSchema(() =>
  host.extend({
    sidebarEnabled: z.boolean().optional(),
    disableImplicitSymlinks: z.boolean().optional()
  })
)
export const ArbiterImportAggregateRootParams = lazyZodSchema(() =>
  host.extend({ rootPath: z.string().min(1), displayName: z.string().optional() })
)
export const ArbiterRescanSourceReposParams = project
export const ArbiterSyncWorktreeContainersParams = lazyZodSchema(projectParams)
export const ArbiterUpdateProjectConfigParams = lazyZodSchema(() =>
  project.extend({
    specHub: z
      .strictObject({
        path: z.string().min(1),
        repoName: z.string().optional(),
        mode: z.enum(['branch_pr', 'main_direct'])
      })
      .nullable()
      .optional(),
    branchNaming: z
      .strictObject({
        specHubTemplate: z.string(),
        codeRepoTemplate: z.string(),
        repoOverrides: z.record(z.string().min(1), z.string())
      })
      .optional(),
    repoBaseBranches: branchMap.optional()
  })
)
export const ArbiterCreateVirtualWorkspaceParams = lazyZodSchema(() =>
  project.extend({ name: z.string().min(1) })
)
export const ArbiterPreviewBranchNamesParams = lazyZodSchema(() =>
  creation.extend({ containerName: z.string().min(1) })
)
export const ArbiterCreatePhysicalWorkspaceParams = lazyZodSchema(() =>
  creation.extend({ name: z.string().min(1), primaryRepo: z.string().min(1).optional() })
)
export const ArbiterSetPrimaryRepoParams = lazyZodSchema(() =>
  workspace.extend({ memberId: z.string().min(1) })
)
export const ArbiterAttachSubReposParams = lazyZodSchema(() => workspace.extend(selection.shape))
export const ArbiterPrecheckDetachSubRepoParams = member
export const ArbiterDetachSubRepoParams = lazyZodSchema(() => member.extend(confirmation.shape))
export const ArbiterPrecheckRemoveContainerParams = workspace
export const ArbiterRemovePhysicalContainerParams = lazyZodSchema(() =>
  workspace.extend(confirmation.shape)
)

export const arbiterParamsSchemas = {
  getSnapshot: ArbiterGetSnapshotParams,
  updateGlobalConfig: ArbiterUpdateGlobalConfigParams,
  importAggregateRoot: ArbiterImportAggregateRootParams,
  rescanSourceRepos: ArbiterRescanSourceReposParams,
  syncWorktreeContainers: ArbiterSyncWorktreeContainersParams,
  updateProjectConfig: ArbiterUpdateProjectConfigParams,
  createVirtualWorkspace: ArbiterCreateVirtualWorkspaceParams,
  previewBranchNames: ArbiterPreviewBranchNamesParams,
  createPhysicalWorkspace: ArbiterCreatePhysicalWorkspaceParams,
  attachSubRepos: ArbiterAttachSubReposParams,
  setPrimaryRepo: ArbiterSetPrimaryRepoParams,
  precheckDetachSubRepo: ArbiterPrecheckDetachSubRepoParams,
  detachSubRepo: ArbiterDetachSubRepoParams,
  precheckRemoveContainer: ArbiterPrecheckRemoveContainerParams,
  removePhysicalContainer: ArbiterRemovePhysicalContainerParams
}
