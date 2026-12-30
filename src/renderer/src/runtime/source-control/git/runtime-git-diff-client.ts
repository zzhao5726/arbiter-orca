import type {
  GitBranchCompareResult,
  GitCommitCompareResult,
  GitDiffResult
} from '../../../../../shared/git/diff/git-diff-compare-types'
import { resolveLocalWorktreePath, type RuntimeGitContext } from './runtime-git-client-context'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '../../rpc/calls/runtime-rpc-result'
import { GIT_DIFF_TOO_LARGE_CODE } from '../../../../../shared/git/diff/git-diff-transport-budget'
import { fromRemoteGitDiffReply } from '../../../../../shared/git/diff/git-diff-symlink-reply'
import { toRuntimeWorktreeSelector } from '../../rpc/targets/runtime-worktree-selector'
import {
  getGitDiffEncodingOptions,
  type GitDiffEncodingOptions
} from '../../../../../shared/git/diff/git-diff-encoding'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'

export function gitDiffEncodingFromSettings(
  settings: Pick<GlobalSettings, 'diffFileEncoding' | 'diffGuessFileEncoding'> | null | undefined
): GitDiffEncodingOptions {
  return getGitDiffEncodingOptions(settings?.diffFileEncoding, settings?.diffGuessFileEncoding)
}

type GitDiffReadOptions = {
  taskFolderWorktreeId?: string
  /** Showing a diff tab or its Retry may start a stopped WSL distro. */
  wakeWslDistro?: boolean
  encoding?: GitDiffEncodingOptions
}

function localDiffTarget(context: RuntimeGitContext, taskFolderWorktreeId?: string) {
  return taskFolderWorktreeId === undefined
    ? { worktreePath: resolveLocalWorktreePath(context) }
    : { worktreePath: context.worktreePath, taskFolderWorktreeId }
}

function remoteDiffTarget(worktreeId: string, checkoutPath: string, taskFolderWorktreeId?: string) {
  return taskFolderWorktreeId === undefined
    ? { worktree: toRuntimeWorktreeSelector(worktreeId) }
    : { worktree: `path:${checkoutPath}`, taskFolderWorktreeId }
}

function localWakeArgs(
  context: RuntimeGitContext,
  options: GitDiffReadOptions | undefined
): { wakeWslDistro?: true } {
  return options?.wakeWslDistro && !context.connectionId ? { wakeWslDistro: true } : {}
}

function rpcWakeArgs(options: GitDiffReadOptions | undefined): { wakeWslDistro?: true } {
  return options?.wakeWslDistro ? { wakeWslDistro: true } : {}
}

function encodingArgs(options: GitDiffReadOptions | undefined): {
  encoding?: GitDiffEncodingOptions
} {
  return options?.encoding ? { encoding: options.encoding } : {}
}

const TOO_LARGE_FOR_CONNECTION: GitDiffResult = {
  kind: 'binary',
  originalContent: '',
  modifiedContent: '',
  originalIsBinary: true,
  modifiedIsBinary: true,
  tooLarge: true,
  tooLargeForConnection: true
}

// Why: a remote host refuses a diff past its reply budget; that is a render mode, like the local read cap, not a failure.
async function orTooLargeForConnection(read: Promise<GitDiffResult>): Promise<GitDiffResult> {
  try {
    return await read
  } catch (error) {
    if (error instanceof RuntimeRpcCallError && error.code === GIT_DIFF_TOO_LARGE_CODE) {
      return TOO_LARGE_FOR_CONNECTION
    }
    throw error
  }
}

export async function getRuntimeGitDiff(
  context: RuntimeGitContext,
  args: {
    filePath: string
    staged: boolean
    stagedInSubmodule?: boolean
    compareAgainstHead?: boolean
    oldPath?: string
  },
  options?: GitDiffReadOptions
): Promise<GitDiffResult> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return orTooLargeForConnection(
      window.api.git.diff({
        ...localDiffTarget(context, options?.taskFolderWorktreeId),
        filePath: args.filePath,
        staged: args.staged,
        ...(args.stagedInSubmodule ? { stagedInSubmodule: true } : {}),
        compareAgainstHead: args.compareAgainstHead,
        ...(args.oldPath ? { oldPath: args.oldPath } : {}),
        connectionId: context.connectionId,
        ...encodingArgs(options),
        ...localWakeArgs(context, options)
      })
    )
  }
  return orTooLargeForConnection(
    callRuntimeRpc(
      target,
      'git.diff',
      {
        ...remoteDiffTarget(
          context.worktreeId,
          context.worktreePath,
          options?.taskFolderWorktreeId
        ),
        ...args,
        ...encodingArgs(options),
        ...rpcWakeArgs(options)
      },
      { timeoutMs: 15_000 }
    ).then(fromRemoteGitDiffReply)
  )
}

export async function getRuntimeGitBranchCompare(
  context: RuntimeGitContext,
  baseRef: string,
  admissionTier: 'interactive' | 'background' = 'interactive'
): Promise<GitBranchCompareResult> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.branchCompare({
      worktreePath: resolveLocalWorktreePath(context),
      baseRef,
      connectionId: context.connectionId,
      admissionTier
    })
  }
  return callRuntimeRpc(
    target,
    'git.branchCompare',
    {
      worktree: toRuntimeWorktreeSelector(context.worktreeId),
      baseRef,
      admissionTier
    },
    { timeoutMs: 15_000 }
  )
}

export async function getRuntimeGitCommitCompare(
  context: RuntimeGitContext,
  commitId: string
): Promise<GitCommitCompareResult> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return window.api.git.commitCompare({
      worktreePath: resolveLocalWorktreePath(context),
      commitId,
      connectionId: context.connectionId
    })
  }
  return callRuntimeRpc(
    target,
    'git.commitCompare',
    // Only opening a commit asks, a user act; the local twin is ungated.
    { worktree: toRuntimeWorktreeSelector(context.worktreeId), commitId, wakeWslDistro: true },
    { timeoutMs: 15_000 }
  )
}

export async function getRuntimeGitBranchDiff(
  context: RuntimeGitContext,
  args: {
    compare: { baseRef: string; baseOid: string; headOid: string; mergeBase: string }
    filePath: string
    oldPath?: string
  },
  options?: GitDiffReadOptions
): Promise<GitDiffResult> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return orTooLargeForConnection(
      window.api.git.branchDiff({
        ...localDiffTarget(context, options?.taskFolderWorktreeId),
        compare: args.compare,
        filePath: args.filePath,
        oldPath: args.oldPath,
        connectionId: context.connectionId,
        ...encodingArgs(options),
        ...localWakeArgs(context, options)
      })
    )
  }
  return orTooLargeForConnection(
    callRuntimeRpc(
      target,
      'git.branchDiff',
      {
        ...remoteDiffTarget(
          context.worktreeId,
          context.worktreePath,
          options?.taskFolderWorktreeId
        ),
        ...args,
        ...encodingArgs(options),
        ...rpcWakeArgs(options)
      },
      { timeoutMs: 15_000 }
    )
  )
}

export async function getRuntimeGitCommitDiff(
  context: RuntimeGitContext,
  args: {
    commitOid: string
    parentOid?: string | null
    filePath: string
    oldPath?: string
  },
  options?: GitDiffReadOptions
): Promise<GitDiffResult> {
  const target = context.target
  if (target.kind === 'local' || !context.worktreeId) {
    return orTooLargeForConnection(
      window.api.git.commitDiff({
        ...localDiffTarget(context, options?.taskFolderWorktreeId),
        commitOid: args.commitOid,
        parentOid: args.parentOid,
        filePath: args.filePath,
        oldPath: args.oldPath,
        connectionId: context.connectionId,
        ...encodingArgs(options),
        ...localWakeArgs(context, options)
      })
    )
  }
  return orTooLargeForConnection(
    callRuntimeRpc(
      target,
      'git.commitDiff',
      {
        ...remoteDiffTarget(
          context.worktreeId,
          context.worktreePath,
          options?.taskFolderWorktreeId
        ),
        ...args,
        ...encodingArgs(options),
        ...rpcWakeArgs(options)
      },
      { timeoutMs: 15_000 }
    )
  )
}
