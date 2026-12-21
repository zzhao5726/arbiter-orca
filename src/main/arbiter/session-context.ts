import { resolveEffectivePrimaryRepo } from '../../shared/arbiter/primary-repo'
import { stripWin32LongPathPrefix } from '../../shared/file-access/windows-path-access'
import { toLinuxPath } from '../../shared/file-access/wsl-paths'
import type { Store } from '../persistence/loading-store/store'
import { getArbiterStore } from './arbiter-workspace-store'

export type ArbiterTerminalStore = Partial<Pick<Store, 'getWorktreeMetaForHost'>>

export function resolveArbiterWorkspaceContext(
  store: ArbiterTerminalStore | null | undefined,
  worktreeId: string | undefined
) {
  if (!worktreeId || !store?.getWorktreeMetaForHost) {
    return null
  }
  const snapshot = getArbiterStore().getSnapshot()
  const workspace = snapshot.workspaces[worktreeId]
  if (!workspace) {
    return null
  }
  const project = snapshot.projects[workspace.repoId]
  const meta = store.getWorktreeMetaForHost(worktreeId, 'local')
  const name = workspace.containerName ?? meta?.displayName
  if (!project || !name) {
    return null
  }
  const members = workspace.kind === 'physical' ? (meta?.taskFolderMembers ?? []) : []
  const primaryMember = resolveEffectivePrimaryRepo(
    members,
    workspace.subRepoMeta,
    workspace.primaryRepo
  )
  const specRoot =
    project.specHub?.mode === 'main_direct'
      ? project.specHub.path
      : members.find((member) => workspace.subRepoMeta[member.memberId]?.isSpecHub)?.checkoutPath
  return { project, workspace, name, members, primaryMember, specRoot }
}

export function resolveArbiterWorkspaceEnv(input: {
  store: ArbiterTerminalStore | null | undefined
  worktreeId: string | undefined
  wsl?: boolean
}): Record<string, string> {
  const context = resolveArbiterWorkspaceContext(input.store, input.worktreeId)
  if (!context) {
    return {}
  }
  const { project, workspace, name, members, primaryMember, specRoot } = context
  const terminalPath = (path: string) =>
    input.wsl ? toLinuxPath(stripWin32LongPathPrefix(path)) : path
  const env: Record<string, string> = {
    ARBITER_ROOT_PROJECT_DIR: terminalPath(project.rootPath),
    ARBITER_WORKSPACE_KIND: workspace.kind,
    ARBITER_WORKSPACE_NAME: name
  }
  if (members.length) {
    env.ARBITER_WORKTREE_REPOS = members
      .map((member) => terminalPath(member.checkoutPath))
      .join(',')
  }
  if (specRoot) {
    env.ARBITER_SPEC_ROOT = terminalPath(specRoot)
  }
  if (primaryMember) {
    env.ARBITER_PRIMARY_REPO = terminalPath(primaryMember.checkoutPath)
  }
  return env
}

export function buildArbiterWorkspaceInstructions(
  store: ArbiterTerminalStore | null | undefined,
  worktreeId: string | undefined
): string | null {
  const context = resolveArbiterWorkspaceContext(store, worktreeId)
  if (!context) {
    return null
  }
  const { project, workspace, name, members, primaryMember, specRoot } = context
  const lines: string[] = [
    '## Arbiter Workspace Context',
    `- Aggregate root (\`ARBITER_ROOT_PROJECT_DIR\`): \`${project.rootPath}\``,
    `- Workspace (\`ARBITER_WORKSPACE_NAME\`): \`${name}\` (kind: \`${workspace.kind}\`)`
  ]
  if (workspace.changeSlug) {
    lines.push(`- Change slug: \`${workspace.changeSlug}\``)
  }
  if (workspace.changeId) {
    lines.push(`- Change ID: \`${workspace.changeId}\``)
  }
  if (specRoot) {
    const mode = project.specHub?.mode ? ` (mode: \`${project.specHub.mode}\`)` : ''
    lines.push(`- SpecHub (\`ARBITER_SPEC_ROOT\`): \`${specRoot}\`${mode}`)
  }
  if (primaryMember) {
    lines.push(
      `- Primary business repo (\`ARBITER_PRIMARY_REPO\`): \`${primaryMember.memberId}\` at \`${primaryMember.checkoutPath}\``
    )
  }
  if (members.length) {
    lines.push('- Mounted sub-repositories:')
    for (const member of members) {
      const tags: string[] = []
      if (workspace.subRepoMeta[member.memberId]?.isSpecHub) {
        tags.push('[SpecHub]')
      }
      if (primaryMember?.memberId === member.memberId) {
        tags.push('[primary]')
      }
      const role = tags.length ? ` ${tags.join(' ')}` : ''
      const branch = member.branch ? ` (branch: \`${member.branch}\`)` : ''
      lines.push(`  - \`${member.memberId}\`${role}: \`${member.checkoutPath}\`${branch}`)
    }
  }
  return lines.join('\n')
}
