import {
  getRuntimeGitBranchDiff,
  getRuntimeGitCommitDiff,
  getRuntimeGitDiff
} from '@/runtime/source-control/git/runtime-git-diff-client'
import { joinGitFilePath } from '@/lib/path'
import { resolveEditorDiffPaths } from '../../loading/useEditorPanelDiffContentLoader'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type {
  GitBranchChangeEntry,
  GitDiffResult
} from '../../../../../../shared/git/diff/git-diff-compare-types'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { stagedRenameSource } from '../../../../../../shared/git/status/git-status-staged-rename-source'
import { acquireCombinedDiffSectionOperation } from './combined-diff-section-connection'
import { withDiffSectionLoadTimeout } from './combined-diff-section-load-timeout'
import type { GitDiffEncodingOptions } from '../../../../../../shared/git/diff/git-diff-encoding'

export function fetchCombinedDiffSection({
  branchCompare,
  commitCompare,
  entry,
  file,
  isAllMode,
  isBranchMode,
  isCommitMode,
  encoding,
  operation = acquireCombinedDiffSectionOperation(file, entry.path)
}: {
  branchCompare: NonNullable<OpenFile['branchCompare']> | null
  commitCompare: NonNullable<OpenFile['commitCompare']> | null
  entry: GitStatusEntry | GitBranchChangeEntry
  file: OpenFile
  isAllMode: boolean
  isBranchMode: boolean
  isCommitMode: boolean
  encoding?: GitDiffEncodingOptions
  operation?: ReturnType<typeof acquireCombinedDiffSectionOperation>
}): Promise<{
  result: GitDiffResult
  operation: ReturnType<typeof acquireCombinedDiffSectionOperation>
}> {
  const { context, filePath, oldPath, taskFolderWorktreeId } = resolveEditorDiffPaths(
    { ...operation.context, worktreeId: file.worktreeId },
    joinGitFilePath(file.filePath, entry.path),
    entry.path,
    entry.oldPath
  )
  const readOptions =
    encoding || taskFolderWorktreeId ? { encoding, taskFolderWorktreeId } : undefined
  const retainResult = async (result: Promise<GitDiffResult>) => {
    const value = await result
    operation.assertCurrent()
    return { result: value, operation }
  }
  if ((isBranchMode || (isAllMode && !('area' in entry))) && branchCompare) {
    return retainResult(
      withDiffSectionLoadTimeout(
        getRuntimeGitBranchDiff(
          context,
          {
            compare: {
              baseRef: branchCompare.baseRef,
              baseOid: branchCompare.baseOid!,
              headOid: branchCompare.headOid!,
              mergeBase: branchCompare.mergeBase!
            },
            filePath,
            oldPath
          },
          readOptions
        )
      )
    )
  }
  if (isCommitMode && commitCompare) {
    return retainResult(
      withDiffSectionLoadTimeout(
        getRuntimeGitCommitDiff(
          context,
          {
            commitOid: commitCompare.commitOid,
            parentOid: commitCompare.parentOid,
            filePath,
            oldPath
          },
          readOptions
        )
      )
    )
  }
  const stagedOldPath = 'area' in entry ? stagedRenameSource(entry) : undefined
  return retainResult(
    withDiffSectionLoadTimeout(
      getRuntimeGitDiff(
        context,
        {
          filePath,
          staged: 'area' in entry && entry.area === 'staged',
          ...(stagedOldPath === undefined ? {} : { oldPath })
        },
        readOptions
      )
    )
  )
}
