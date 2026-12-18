import { ARBITER_WORKSPACE_TERMINAL_ENV_KEYS } from '../../shared/arbiter/env'
import { stripWin32LongPathPrefix } from '../../shared/file-access/windows-path-access'
import { toLinuxPath } from '../../shared/file-access/wsl-paths'
import type { Store } from '../persistence/loading-store/store'
import { getArbiterStore } from './arbiter-workspace-store'

export type ArbiterTerminalStore = Partial<Pick<Store, 'getWorktreeMetaForHost'>>

export function applyArbiterTerminalEnv(input: {
  env: Record<string, string>
  store: ArbiterTerminalStore | null | undefined
  worktreeId: string | undefined
  wsl?: boolean
  envToDelete?: string[]
}): void {
  const { env, store, worktreeId, envToDelete } = input
  for (const key of ARBITER_WORKSPACE_TERMINAL_ENV_KEYS) {
    delete env[key]
  }
  if (!worktreeId || !store?.getWorktreeMetaForHost) {
    return
  }
  const snapshot = getArbiterStore().getSnapshot()
  const workspace = snapshot.workspaces[worktreeId]
  if (!workspace) {
    return
  }
  const project = snapshot.projects[workspace.repoId]
  const meta = store.getWorktreeMetaForHost(worktreeId, 'local')
  const name = workspace.isDefault ? '默认' : (workspace.containerName ?? meta?.displayName)
  if (!project || !name) {
    return
  }

  const terminalPath = (path: string) =>
    input.wsl ? toLinuxPath(stripWin32LongPathPrefix(path)) : path
  env.ARBITER_ROOT_PROJECT_DIR = terminalPath(project.rootPath)
  env.ARBITER_WORKSPACE_KIND = workspace.kind
  env.ARBITER_WORKSPACE_NAME = name
  const members = workspace.kind === 'physical' ? meta?.taskFolderMembers : undefined
  if (members?.length) {
    env.ARBITER_WORKTREE_REPOS = members
      .map((member) => terminalPath(member.checkoutPath))
      .join(',')
  }
  const specRoot =
    project.specHub?.mode === 'main_direct'
      ? project.specHub.path
      : members?.find((member) => workspace.subRepoMeta[member.memberId]?.isSpecHub)?.checkoutPath
  if (specRoot) {
    env.ARBITER_SPEC_ROOT = terminalPath(specRoot)
  }

  // Providers apply deletions after merging explicit env; keep only stale keys on the list.
  if (envToDelete) {
    for (const key of ARBITER_WORKSPACE_TERMINAL_ENV_KEYS) {
      const index = envToDelete.indexOf(key)
      if (env[key] !== undefined && index !== -1) {
        envToDelete.splice(index, 1)
      }
    }
  }
}
