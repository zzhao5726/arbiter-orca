# 运行中子仓热插拔与安全卸载规范

## Purpose

定义 `arbiter-orca` 物理多仓容器的并发串行化与运行中热插拔契约、全链路 Diff（变更/分支/提交）与授权刷新、防 TOCTOU 与 `gitdir`/`inode` 身份校验的原子卸载预检、分支删除资格以及活跃会话占用的延迟清理规范。

## ADDED Requirements

### Requirement: 运行中子仓动态挂载与全链路即时刷新

系统必须按宿主与工作区串行化执行子仓挂载，操作期间不得中断同工作区内正在运行的终端会话，并在完成后立即联动刷新左侧树、右侧多仓版本控制、全部编辑器 Diff 路由与文件访问授权。

#### Scenario: 运行中追加挂载新子仓且终端保持存活

- **WHEN** 用户在已有活跃终端的物理容器内从静态候选池选择新增业务子仓执行挂载
- **THEN** 系统在工作区互斥锁内按模板或覆盖分支检出新子仓（记录 `branchCreatedByOrca`），同工作区内活跃 PTY 与 Agent 会话保持存活不中断
- **AND** 随后新开的终端立即读取到包含新挂载仓路径的 `ARBITER_WORKTREE_REPOS`

#### Scenario: 热挂载后全链路 Diff（含 branchDiff/commitDiff）与双通道实时刷新

- **WHEN** 主进程或远端 Runtime 完成子仓挂载并更新 `.orca-task-folder.json`、`WorktreeMeta.taskFolderMembers` 与 Sidecar
- **THEN** 失效 `allowed-roots-cache`、刷新 `registered-worktree-roots-cache` 并调用公开方法 `runtime.notifyArbiterWorkspacesChanged(...)`（本地经 `ProcessRuntimeNotifier` 转 IPC、远端经 `runtime.clientEvents.subscribe` 推送）联动 `worktreesChanged` 与 `workspaceMetadataSet`
- **AND** `GitDiff`、`GitBranchDiff` 与 `GitCommitDiff` 共享 Zod Schema 及生成目录均包含可选 `taskFolderWorktreeId`；渲染端保留 `worktreeId` 并传成员 `checkoutPath` 与 `taskFolderWorktreeId`（远端 RPC 固定发送 `worktree: 'path:' + checkoutPath`），宿主整条命令链路双参透传 `resolveRuntimeGitTarget(selector, taskFolderWorktreeId?)` 并经 `findCompanionGitMember` fail-closed 校验成员路径消除多子仓同名文件歧义

#### Scenario: SpecHub 按双模式挂载或注入

- **WHEN** 物理容器启用 SpecHub 且项目配置为 `branch_pr` 或 `main_direct` 模式
- **THEN** `branch_pr` 模式将 SpecHub 作为 `isSpecHub: true` 子仓挂载入容器，`main_direct` 模式不建 worktree 并将 `specHub.path` 纳入授权白名单与 `ARBITER_SPEC_ROOT`

### Requirement: 原子安全卸载预检、防 TOCTOU 重验与身份校验

在卸载单个子仓或删除整个物理容器前，系统必须默认执行全仓原子安全预检并签发 `precheckDigest`，同时核验容器 `realpath`、`gitdir` 与 `.git` `inode` 身份；执行操作前在互斥锁内重验摘要，防止目录替换误删与 TOCTOU 状态过期。

#### Scenario: 存在脏文件、未推送提交或非忽略残留时拦截并路由确认流

- **WHEN** 目标子仓存在未提交修改、未跟踪文件、未推送提交（有/无 upstream）或基准引用缺失，或容器根存在非忽略残留文件，用户触发单仓卸载或右键删除整容器
- **THEN** 统一删除流路由至 `precheckRemoveContainer`/`precheckDetachSubRepo` 并打开预检确认弹窗展示逐仓阻断明细（不直接调用旧版纯文本弹窗）

#### Scenario: 无 upstream 分支的统一未推送计数与基准缺失 fail-closed 阻断

- **WHEN** 单仓卸载预检或整容器删除预检检查尚无 upstream 跟踪分支的新建 Orca 分支
- **THEN** 系统按 `baseOid` -> 成员 `baseBranch` -> 源仓 `defaultBranch` 优先级解析基准提交统计 `<basisOid>..HEAD` 并写入 `precheckDigest` 输入；若基准引用全部缺失或不可解析，标记 `base_ref_missing` 并阻断操作（绝不静默按 0 放行）

#### Scenario: 防 TOCTOU 摘要过期拦截与显式强制确认放行

- **WHEN** 预检与用户确认之间工作区文件、提交数或基准引用发生变化导致锁内重算 `precheckDigest` 不一致，或用户针对最新摘要确认强制执行
- **THEN** 摘要不一致时系统以 `precheck_stale` 拦截并返回最新明细要求二次确认；摘要一致且确认后放行执行清理

#### Scenario: gitdir 与 inode 身份校验防误删及 SpecHub 单仓保护

- **WHEN** 待卸载成员目录的实时 `gitdir`、`stat.ino` 或 `realpath` Containment 与记录失配，或用户单独卸载 `isSpecHub: true` 子仓
- **THEN** 身份失配时抛出 `identity_mismatch` 保留现场目录不强删；单独卸载 SpecHub 被拒绝（仅整容器删除时允许统一清理）

### Requirement: 分支删除资格控制与活跃会话延迟空容器清理

卸载回收本地分支时必须同时校验创建来源、当前检出与受保护分支集合，绝不误删复用分支或存量反推分支；全部子仓卸载后若工作区仍存在活跃会话或被占句柄，必须保留容器目录延迟清理以维持终端 CWD 可用。

#### Scenario: 仅清理自建非受保护分支而保留复用与反推分支

- **WHEN** 卸载子仓或删除容器时执行关联分支清理
- **THEN** 系统仅对 `branchCreatedByOrca === true`、当前仍检出且不属于主干/`defaultBranch`/`baseBranch`/他处已检出集合的分支执行删除
- **AND** 复用已有分支（`reused-local`/`reused-remote`）与存量反推分支（`recovered`）默认保留并记入 `keptBranches`

#### Scenario: 末仓卸载存在活跃会话时通过统一退出观察器延迟清理空容器

- **WHEN** 用户卸载物理容器内最后一个已挂载子仓时检测到存在活跃 PTY/结构化 Agent 会话或系统句柄占用
- **THEN** 系统保留容器目录与空 `.orca-task-folder.json` 并标记 `emptyCleanupState: 'pending_cleanup'`，避免终端工作目录失效或 Windows 句柄报错
- **AND** `createArbiterPendingCleanupObserver` 分别挂载于 `attachOrcadRuntimeServices`（覆盖桌面后台与独立 `orcad`）及 `initializeMainProcessRuntime`（覆盖进程内桌面含无窗口状态）并经 `registerCleanup` 统一退订，聚合 `onAnyPtyExit`、`onPtyUnregistered` 与 `StructuredAgentSessionHost.subscribeStatus` 信号防抖复核清理空目录（期间再热挂则恢复 `active`）
