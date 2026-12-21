import type { ExecutionHostId } from '../execution-host/execution-host'

export type { ExecutionHostId }
export type { TaskFolderMemberCheckout } from '../project/task-folder/task-folder-types'

export type ArbiterGlobalConfig = {
  sidebarEnabled: boolean
  disableImplicitSymlinks: boolean
}

export type SpecHubConfig = {
  path: string
  repoName?: string
  mode: 'branch_pr' | 'main_direct'
}

export type WorkspaceBranchNamingOverride = {
  codeRepoTemplate?: string
  specHubTemplate?: string
}

export type BranchNamingConfig = {
  specHubTemplate: string
  codeRepoTemplate: string
  repoOverrides: Record<string, string>
}

export type DiscoveredSourceRepo = {
  relPath: string
  name: string
  absPath: string
  domainGroup: string
  defaultBranch: string
}

export type ArbiterAggregateProject = {
  repoId: string
  executionHostId?: ExecutionHostId
  rootPath: string
  specHub?: SpecHubConfig | null
  branchNaming: BranchNamingConfig
  repoBaseBranches: Record<string, string>
  discoveredRepos: DiscoveredSourceRepo[]
  lastScannedAt?: number
  rootWorkspaceDismissed?: boolean
}

export type BranchOrigin = 'created' | 'reused-local' | 'reused-remote' | 'recovered'
export type IdentityOrigin = 'creation' | 'recovered'
export type EmptyCleanupState = 'active' | 'pending_cleanup'

export type MountedSubRepoMeta = {
  isSpecHub: boolean
  baseBranch?: string
  baseOid?: string
  baseOrigin?: string
  branchOrigin: BranchOrigin
  identityOrigin: IdentityOrigin
}

export type ArbiterWorkspaceExt = {
  repoId: string
  worktreeId: string
  executionHostId?: ExecutionHostId
  kind: 'virtual' | 'physical'
  isDefault: boolean
  containerName?: string
  createdWithZeroRepos?: boolean
  emptyCleanupState?: EmptyCleanupState
  changeSlug?: string
  changeId?: string
  branchNaming?: WorkspaceBranchNamingOverride
  // memberId 与源仓 relPath 相同，独立于宿主上的 checkoutPath。
  primaryRepo?: string
  subRepoMeta: Record<string, MountedSubRepoMeta>
}

export type ArbiterSnapshot = {
  schemaVersion: number
  featureFlags: ArbiterGlobalConfig
  projects: Record<string, ArbiterAggregateProject>
  workspaces: Record<string, ArbiterWorkspaceExt>
}

export type ArbiterWorkspacesChanged = {
  executionHostId?: ExecutionHostId
  repoId?: string
  worktreeId?: string
}

export type BranchPreviewItem = {
  relPath: string
  branch: string
  baseBranch: string
  isSpecHub: boolean
}

export type UnpushedBasisKind =
  | 'upstream'
  | 'recorded-base-oid'
  | 'member-base-branch'
  | 'default-base-branch'
  | 'missing'

export type UnpushedCheckResult =
  | {
      unpushedCheckStatus: 'ok'
      unpushedBasisKind: Exclude<UnpushedBasisKind, 'missing'>
      unpushedBasisRef: string | null
      unpushedBasisOid: string
      unpushedCommits: number
    }
  | {
      unpushedCheckStatus: 'base_ref_missing'
      unpushedBasisKind: 'missing'
      unpushedBasisRef: null
      unpushedBasisOid: null
      unpushedCommits: null
    }

export type UnmountPrecheckItem = UnpushedCheckResult & {
  memberId: string
  checkoutPath: string
  dirtyFiles: string[]
  untrackedFiles: string[]
  leftoverFiles: string[]
}

export type UnmountPrecheckResult = {
  allowed: boolean
  blockedReason?: string | null
  isSpecHub: boolean
  precheckDigest: string
  items: UnmountPrecheckItem[]
  leftoverFiles: string[]
}

export type ContainerRemovePrecheckResult = UnmountPrecheckResult
