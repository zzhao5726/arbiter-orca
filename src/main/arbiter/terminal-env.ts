import { ARBITER_WORKSPACE_TERMINAL_ENV_KEYS } from '../../shared/arbiter/env'
import { resolveArbiterWorkspaceEnv, type ArbiterTerminalStore } from './session-context'

export type { ArbiterTerminalStore }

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
  Object.assign(env, resolveArbiterWorkspaceEnv({ store, worktreeId, wsl: input.wsl }))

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
