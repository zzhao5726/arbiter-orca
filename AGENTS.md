# Never steal focus

- Run tests and agent-launched apps with `ORCA_BACKGROUND_LAUNCH=1`. Never show, focus or activate windows on the user's desktop; use CDP screenshots of hidden renderers.

# Checks

For end-to-end branch review and PR submission, use [review-and-submit](docs/agents-md-refs/review-and-submit/SKILL.md).

CI runs everything on every push, and this machine is shared with other agents. Local checks only catch what you'd be embarrassed to push.

- **Your own scripts count too.** Fuzzers, simulators, benchmarks and before/after comparisons use at most 2 workers and the smallest sample that answers the question. Never one worker per core.
- `/tmp` is RAM on many Linux machines. Put checkouts, builds, installs and captures in `~/.cache/<task>`, and delete them when you finish.
- Run them under `timeout`, not detached (`nohup`, `setsid`), and stop every app, emulator, container and server you started before you finish.
- In a comparison loop, close any database a case opened for itself in `finally` with `db.close()`. Even `:memory:` databases hold native memory, and test teardown runs after the whole loop.
- In `mobile/`, `pnpm android:check <AVD> -- <command>` runs a foreground command on a temporary headless emulator and closes it afterward. [Several checks can share one boot](mobile/README.md#run-checks-on-a-temporary-android-emulator).

- Run `pnpm check:changed` once, right before pushing. Never `--no-verify`. It queues behind other agents' runs, so give it time and don't wrap it in your own lock.
- `pnpm test:targets <source-file>` lists direct tests before you edit. Omit the path to preview preflight's selection for the current diff. Neither command starts test workers.
- While iterating, run only what you touched: `pnpm test <file> --maxWorkers=2`, `pnpm tc:node|tc:web|tc:cli`, `oxlint --threads=2`/`oxfmt --threads=2` on your files. Never run the full suite or tests for code you didn't change. That's CI's job ([details](.github/CONTRIBUTING.md#targeting-local-tests)).
- If a check fails, fix the cause before re-running. If it fails twice, stop and report.
- **Never run raw `tsc`** (`tsc`, `npx tsc`, `node_modules/.bin/tsc`, `pnpm exec tsc`). Use `pnpm tc:node|tc:web|tc:cli` (or `node config/scripts/typecheck/project-execution/run-typecheck-projects-in-parallel.mjs --project=...` when avoiding `pnpm`), which runs incremental `bun check`.
- **Never run raw `vitest`** (`npx vitest`, `node_modules/.bin/vitest`, `node node_modules/vitest/vitest.mjs`, `pnpm exec vitest`): it skips the shared transform cache and costs twice the CPU, so the config refuses it. Use `pnpm test <file>` (or `node config/scripts/test-runtime/execution-policy/run-vitest.mjs run --config config/vitest.config.ts <file>` when avoiding `pnpm`), which uses the pinned Bun and the transform cache.

# Architecture

[`docs/ARCHITECTURE.md`](./docs/ARCHITECTURE.md) maps the processes, what each owns, and where new code goes.

# Repo Rules

- **Do not add tests by default, including for bug fixes.** Prove the change by running it (app via CDP screenshot, CLI, script).
  - Write one only if you can name the data loss, security hole, race, wire/parser break or cross-platform path bug it catches. Can't name it? Don't write it.
  - Add a case to the existing test that owns the behavior before creating a file. Call real code with minimal mocks, hardcode expectations, and make sure it fails if the fix is reverted.
  - To check a regression, replay the relevant case (`-t <name>`) on the actual pre-fix code under an external process timeout. A stuck promise loop can starve Vitest’s own timer.
  - Never create a `.test.tsx`. Never test UI, wiring/IPC glue, mock calls, copy, constants or timing. Critical user flows go in `tests/e2e/golden-journeys`.
  - Delete low-value tests you touch instead of updating them. Read the [checklist](./docs/agents-md-refs/test-antipatterns.md) before adding any test; [perf contracts](./docs/agents-md-refs/test-antipatterns.md#perf-contracts) go only in `*.performance.test.*`.

# React update loops

- Keep render pure, including memo factories. Derive values directly, update state in the owning event, and use `CollapsePresence` from `@/components/ui/collapse` to retain content while closing. A fresh object can defeat a conditional setter on every retry (#89180).
- Measure an independent container or hidden sizing row. If a layout choice affects its own inputs, bound the number of synchronous retries. Preserve snapshot identity for unchanged store data.
- `pnpm check:render-write-ratchet` rejects `if (value !== last) setLast(value)` in render when `value` is a new object each time. Compare an id or revision instead; don't move the loop into an effect.

# Renderer store

Use `useAppStoreKey`, `useAppStoreEntry` or `useAppStoreFields` from `@/store/use-app-store-keys` for reactive reads and `appStoreActions` for commands. See [store guidance](src/renderer/src/store/AGENTS.md) when editing a store reader or writer, including in components.

# Design System

All UI work — layout, color, typography, spacing, component selection, UX behavior — must follow [`docs/STYLEGUIDE.md`](./docs/STYLEGUIDE.md). Use the tokens defined in `src/renderer/src/assets/main.css` (the canonical source) and the shadcn primitives in `src/renderer/src/components/ui/`. Don't invent new color values, font sizes, or shadow tiers when a documented one already covers the role.

# Electron UI Validation

- Always run tests and agent-launched apps in the background with `ORCA_BACKGROUND_LAUNCH=1`.
- Never steal monitor focus or reveal test windows: no `show()`, `showInactive()`, `bringToFront()`, `app.focus()`, or OS activation. Use CDP screenshots of hidden renderers.
- Keep native-focus and visible-window tests paused on the user's desktop; run them on an isolated display or CI.
- Rebuild modified launch-policy code before running an app (stale build wrappers are not safe).
- Use the `$electron` skill and Playwright CDP for rendered Orca UI checks. Do not use computer-use for Orca UI validation.
- Rendered UI E2E checks need an explicit, reproducible viewport and state.
- Screenshot presentational components without Electron: `pnpm fixtures:shot <id>` ([fixtures](docs/agents-md-refs/component-fixtures.md)).
- Screenshots/GIFs: dev build with seeded data, fixtures or mockups only; never real data.

# Code Style

## Avoid Comments

- Only use when code does not describe
- BE CONCISE. 1 LINE if possible (why not how)

# First Class Citizens

Every change must consider these areas:

1. Cross-Platform Support (mac/linux/windows)
   - Guard platform-specific behavior at runtime; use platform-aware shortcuts, paths, and existing process wrappers. Before changing platform-specific code, processes, shells, shortcuts, paths, or native modules, read [`docs/agents-md-refs/cross-platform-support.md`](./docs/agents-md-refs/cross-platform-support.md).
2. Remote hosts
   - Features should work locally and on remote hosts
3. Mobile
4. Folder Workspaces
   - Don't assume every workspace is a git worktree.

# Footguns

## Git / GitHub

If changing code around `git`, `gh`, source-control, or review behavior read [`docs/agents-md-refs/git-workflow.md`](./docs/agents-md-refs/git-workflow.md).

In a shared clone, fetch just the ref you need with `git fetch --no-tags origin <ref>`. A fetch with `--depth` can cut off history and slow down pushes in every worktree. Use a separate clone for shallow history.

To find lines matching any of several literal names in one commit, search once with `git grep -nF -e parsePaneKey -e getWorkspaceSession HEAD -- src/main/`. For a longer list, `git grep -nF -f - HEAD -- src/main/` reads one name per line from stdin.

To list files whose contents match a pattern across local commits, try `git rev-list --max-count=6 HEAD | pnpm -s history:grep 'runtime-electron-ratchet' config/scripts`. It reads one full commit ID per line and prints one JSON result per commit, reusing matches in unchanged files.

# Arbiter Fork 更新与发布规范

本仓库为 `stablyai/orca`（`upstream`）的 Fork（`origin`：`zzhao5726/arbiter-orca`，主分支 `main`）；以下规则优先于上文默认检查说明。

- **禁止本地与常在线节点构建**：本地与 `192.168.31.254` 常在线节点均不执行 `pnpm install`、`pnpm build*`、`pnpm check:changed`、`pnpm tc:*`、`pnpm run typecheck*`、`oxfmt`/`oxlint`、`ensure-native-runtime`、`node-gyp` 或启动 Electron；本地改动代码前仅按需运行 `./node_modules/.bin/oxfmt --check`、`./node_modules/.bin/oxlint` 等零安装静态检查（禁止用 `pnpm exec` 触碰 `pnpm-lock.yaml`）。依赖安装、生成文件重算、全套静态校验、`typecheck:ci`、双平台构建与 Release 统一由 GitHub Actions 完成。
- **发布流程（禁止直推 `main`）**：
  1. 从最新 `origin/main` 切业务分支开发并推送。
  2. 确认无进行中的 `release`（串行、一次仅一个合并），实时从 `main` 拉出 `release`（新建不触发构建），在 GitHub 提 PR 合入 `release` 并在 PR 正文写发布说明；合并后自动触发双平台构建发布（版本号自动对齐已同步的上游 Orca 最新稳定版 `<已同步上游Orca版本>-arbiter.<UTC时间戳>`，同步上游时自动附加新增覆盖的上游 Release 更新摘要；PR 正文为空且无新增上游版本时回退 `--generate-notes`）。
  3. 双平台构建与 Release 发布成功后，由 `.github/workflows/arbiter-preview-retry.yml` 的 `merge_release` 任务自动创建 PR 并保留 Merge commit（禁止 Squash merge）将 `release` 合并回 `main`，同时删除 `release` 与已合入 `main` 的 `sync/upstream-*` 远端分支；若自动合并失败（如冲突），则保留 `release` 并创建/更新带 `arbiter-build-failed` 标签的 Issue 转人工处理。
- **免发版通道（纯文档/归档/规范/维护性 CI）**：仅修改 `openspec/**`、`docs/**`、`AGENTS.md` 或纯维护性同步/重试 CI 文件（`.github/workflows/arbiter-upstream-sync.yml`、`.github/workflows/arbiter-preview-retry.yml`、`config/scripts/release/arbiter/sync-upstream-release.mjs`、`config/scripts/release/arbiter/verify-arbiter-customizations.mjs`、`config/scripts/release/arbiter/retry-preview-hosted-runner.mjs`）时，从最新 `origin/main` 切 `docs/*` 或 `chore/*` 分支，在 GitHub 提 PR 直接合入 `main`（不经过 `release`、不触发构建；`.github/workflows/arbiter-preview.yml` 已配置 `paths-ignore` 防呆）。涉及代码、依赖、打包配置或需要触发发布的 workflow 变更，继续严格走 `业务分支 -> release（构建发布）-> 自动合回 main`。
- **预览版 `orcad-template` 构建方式**：`.github/workflows/arbiter-preview.yml` 的 `orcad-template` 阶段在单台 `ubuntu-latest` 上通过 `config/scripts/release/arbiter/hydrate-upstream-orcad-prebuilds.mjs` 复用上游同版本 Release 的 9 平台预编译原生槽位，并仅用本仓源码重打共享 JS 组装模板，不再触发上游跨平台测试矩阵。
- **上游自动同步与预览版后续处理**：`.github/workflows/arbiter-upstream-sync.yml` 每天定时（北京时间 `09:00`，也支持手动指定 `target_tag` 与 `source_branch`）检测 `stablyai/orca` 最新稳定桌面 Tag，无冲突且通过生成文件重算、`verify-arbiter-customizations.mjs`、本地化校验、RPC 目录校验与 `typecheck:ci` 后推送 `sync/upstream-<TAG>` 并保留 Merge commit 合入空闲 `release` 触发双平台构建；遇冲突或校验失败会创建/更新带 `arbiter-sync-needs-agent` 标签的结构化 Issue 交由常在线节点处理。`192.168.31.254` 常在线节点仅执行冲突解决与零依赖校验（`git diff --quiet <TAG> -- pnpm-lock.yaml` 与 `verify-arbiter-customizations.mjs`），推送分支后通过 `gh workflow run arbiter-upstream-sync.yml -f target_tag=<TAG> -f source_branch=<BRANCH> -f force_run=true` 交回云端校验与发版推进（连续 `checks_failed` 达 2 次自动标为 `arbiter-sync-blocked` 转人工）。`.github/workflows/arbiter-preview-retry.yml` 在 `Arbiter 预览版` 全部失败任务均为托管 runner 未分配取消（`stepCount == 0`）且未达上限（30 次）时自动调用 `rerun-failed-jobs`，真实构建失败则创建 `arbiter-build-failed` Issue；构建与 Release 发布成功后自动将 `release` 合回 `main` 并清理分支。两者依赖仓库 Secret `ARBITER_SYNC_TOKEN`（Classic PAT 勾选 `repo` + `workflow`；或 Fine-grained PAT 授予 `Contents`、`Pull requests`、`Workflows`、`Issues`、`Actions` 读写权限）。
- **场景 1（从 `upstream` 同步更新）**：切同步分支（如 `sync/upstream-<YYYYMMDD>`）执行 `git merge upstream/main` 并按上方流程发布；`业务分支 -> release` 与 `release -> main` 两步均须保留 Merge commit（禁止 Squash/Rebase），并核对定制点未被覆盖：`src/shared/updater/release-channel.ts`、`config/electron-builder.config.cjs`、`src/main/updater/mac-install/mac-adhoc-self-updater.ts`、`src/main/updater/releases/updater-changelog.ts`、`config/scripts/release/arbiter/`、`src/renderer/src/arbiter/`、`.github/workflows/arbiter-preview.yml`、`AGENTS.md`。
- **场景 2（当前仓库特定更新）**：切业务分支（`feat/*`、`fix/*`）完成改动，按上方流程合入 `release` 构建并回合并 `main`。
