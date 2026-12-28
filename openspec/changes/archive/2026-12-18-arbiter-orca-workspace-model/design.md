# Arbiter-Orca 多仓聚合项目与工作空间体系技术方案

## 1. 背景与约束

### 1.1 业务背景

工程实践中存在大量非 Git 根目录的多级聚合工作空间：例如 `ying-dev` 在非 Git 根目录下按 `callcenter/`、`collection/`、`common/`、`crm/`、`cy/`、`iop/` 六个业务域组织了约 79 个独立 Git 仓库，单个需求通常仅并行改动其中 2 至 3 个仓库；而 `self-dev` 在一级根目录下混排独立仓库与二级聚合目录（如 `jianjoe/` 下多个子仓），并已存在 `.worktrees/` 隔离工作区。

上游 `stablyai/orca` 虽然提供了 `kind: 'folder'` 仓库、`Project`/`ProjectMember` 与 `TaskFolder` 机制，但在聚合目录模型下存在以下关键缺口：

1. **源仓发现截断与误扫**：`scanNestedRepos` 默认最大深度 3、默认上限 100 仓，且未将 `.worktrees` 加入 `SKIPPED_DIRS`，存在深度不足与将历史 worktree 误扫为源仓的风险；同时批量导入后将子仓写入 `Project.members` 或独立 `Repo`，导致百仓级监听与右侧面板开销过高。
2. **默认全量软链接污染**：`materializePlainFolderTaskFolder` 默认调用 `linkLooseFiles` 对父目录非 Git 文件与子目录进行全量软链接，且未向终端统一注入根目录与挂载仓上下文环境变量。
3. **缺少二元工作空间与默认虚拟空间保护**：原生 `folder` 工作区未区分布置顶不可删改名的「默认」虚拟空间、自建命名虚拟空间与 `<root>/.worktrees/<name>/` 物理多仓容器，也缺少对 `<root>/.worktrees/*` 存量容器的自动反推纳管。
4. **运行中子仓热插拔与全链路路由未打通**：`attachTaskFolderMember`/`detachTaskFolderMember` 仅存在于 `task-folder-materializer.ts` 测试路径中，未接通 IPC/Runtime RPC/Preload/UI；`git:branchDiff`/`git:commitDiff` 未在 `taskFolderMembers` 场景下完成成员路径映射与授权透传；缺乏分支命名模板、单仓基准分支覆盖、已有分支复用及原子安全卸载预检确认流。

### 1.2 仓内规范与架构约束声明

本仓未设置 `docs/architecture.md`，SpecHub 根配置 `openspec/config.yaml` 采用 `schema: spec-driven`。本方案与仓库现有规范完全对齐，无冲突点：

1. **类型校验与 Lint 约束（`AGENTS.md`）**：严禁直接调用裸 `tsc`，所有类型检查使用 `pnpm tc:node`、`pnpm tc:web`、`pnpm tc:cli`，静态检查使用 `oxlint`/`oxfmt`；Renderer 状态订阅严格遵守 `src/renderer/src/store/AGENTS.md`，使用 `useAppStoreKey`/`useAppStoreEntry`/`useAppStoreFields` 与 `appStoreActions`。
2. **设计系统约束（`docs/STYLEGUIDE.md`）**：新增左侧目录树外壳与选仓/配置/预检弹窗全部使用 `src/renderer/src/assets/main.css` 语义 Token 与 `src/renderer/src/components/ui/` 原语，不硬编码色值或自定义阴影层级。
3. **跨平台与 Git 基线（`docs/agents-md-refs/cross-platform-support.md`、`git-workflow.md`）**：路径拼接一律使用 `node:path`；快捷键与文案按运行时平台区分 `⌘`/`Ctrl+`；Windows 下目录符号链接使用 `junction` 并剥离 `\\?\` 前缀；WSL 环境变量同步写入 `WSLENV` 映射；所有 Git 操作兼容 **Git >= 2.25**，禁止无界 `--all` 或 `ls-tree -r` 扇出。
4. **First Class Citizen 宿主机边界**：全部新增操作严格按 `executionHostId` 分派，支持 `local`（本机）与 `runtime:<envId>`（远端 `orcad` 运行时独立自治）；对于无远端运行时进程的裸 `ssh:<connId>` 宿主保持严格 fail-closed 拦截与明确提示，绝不静默回退操作本机文件系统。
5. **持久化与核心投影边界**：**严禁修改**上游 SQLite 核心表结构（`profile-state.db`、`PersistedState`、`GlobalSettings`），全部新增聚合项目配置、静态源仓索引、工作空间扩展属性及功能开关写入独立 Profile 级 Sidecar 文件 `orca-arbiter-workspaces.json`，并将工作空间状态投影至 Orca 原生 `Repo(kind: 'folder')` 与 `WorktreeMeta(taskFolderId, taskFolderRoot, taskFolderMembers)`。对于 `repo.kind === 'folder'` 下上游单仓 `pullRequestTabScope` 与 `ChecksPanelBody` 禁用的现有契约，保持虚拟空间静默降级、物理多仓容器通过 `TaskFolderUnifiedSourceControl` 内置 `TaskFolderPrStatusBadge` 聚合 PR/Checks，同时通过明确的薄接缝补齐 `git:branchDiff`/`git:commitDiff`、项目导入、设置开关与整容器删除预检确认链路。

---

## 2. 目标与非目标

### 2.1 技术目标

1. **聚合根项目与静态深层索引**：支持通过项目导入入口引入非 Git 聚合根并保留单 Git 仓原生路径；实现 10 层递归扫描与按相对路径一级目录生成业务域分组，排除 `.worktrees`/构建产物/隐藏目录/symlink/`.git` 文件指针，源仓仅存于 Sidecar 静态索引池，不触发全量后台监控。
2. **二元工作空间模型投影**：每个聚合根自动维护置顶、不可删改名的「默认」虚拟空间及自建命名虚拟空间（共享根目录、禁止整根递归监听与自动升级 Git 仓、右侧非 Git 面板静默降级），并支持 `<root>/.worktrees/<name>/` 物理多仓容器（含受管 0 仓容器）及 10 层深度存量容器反推纳管。
3. **物理容器编排与分支模板**：支持创建勾选 0 至 N 仓及可选 SpecHub（`branch_pr` / `main_direct` 双模式）的物理容器，强制容器名与路径 containment 校验；建树前执行全仓分支锁占前置预检，支持 `{slug}`/`{change_id}`/`{repo}` 分支模板、单仓基准分支覆盖、本地/远端已有分支复用检出及按仓追踪 `branchCreatedByOrca`。
4. **关闭隐式软链与跨端环境注入**：关闭父目录非 Git 内容全量软链，改为在本地 PTY、Daemon PTY、Runtime/Remote `orcad` 与 WSL 终端统一注入 `ARBITER_*` 环境变量，并在 6 处嵌套剥离清单中同步清理。
5. **运行中热插拔、全链路 Diff 与原子安全卸载**：提供运行中追加/卸载子仓能力（per-worktree 串行互斥锁），不中断活跃终端并联动刷新左侧树、右侧 `TaskFolderUnifiedSourceControl`、编辑器变更/分支/提交 Diff 及 Authorized Roots；卸载与删容器执行基于 `precheckDigest` 防 TOCTOU 的全仓原子预检、`gitdir`/`inode` 身份校验、`branchCreatedByOrca` 回收限制与活跃会话占用时的空容器延迟清理。
6. **可切换左侧外壳与低冲突演进**：通过设置页与侧边栏双向可达开关在定制三级目录树与上游原生侧边栏间切换，直接复用 `WorktreeCard`、`WorktreeCardAgents`、`WorktreeContextMenu` 与键盘导航 Hook，并将右键删除流路由至逐仓预检确认弹窗；按 `executionHostId` 分派本地与远端运行时。

### 2.2 非目标（Non-Goals）

1. 不重做终端仿真、Agent CLI 启动适配、移动端加密通信协议、内嵌浏览器 Design Mode 或插件权限沙箱。
2. 不自建平行的右侧多仓 Source Control、代码 Diff 编辑器或单独的多仓 PR/Checks 面板，虚拟空间保持降级空态，物理容器通过既有 `TaskFolderUnifiedSourceControl` 及其 `TaskFolderPrStatusBadge` 展示多仓状态与 PR/Checks。
3. 不改变普通单 Git 仓库项目的既有开箱流程与非定制工作区配置。
4. 不将 Arbiter 的 SpecFlow 四阶段协同看板、AST/LSP 索引或跨终端协同通信协议并入本期改造。
5. 不改动上游原生持久化主 Schema；裸 SSH 宿主（无 `orcad` Runtime）不强行支持远程多仓聚合编排，统一 fail-closed 拦截提示；移动端与远端轻量同步首期保障工作区列表、终端会话与文件根路径授权可用。

---

## 3. 核心流程与架构图

### 3.1 总体架构与二元工作空间流程

```mermaid
flowchart TD
  ImportRoot["导入菜单 / 拖拽目录 (校验 executionHostId: local | runtime)"] --> CheckHost{"是否为裸 ssh 宿主?"}
  CheckHost -- "是" --> FailClosed["fail-closed 拦截提示 (仅支持 local / runtime)"]
  CheckHost -- "否" --> CheckKind{"是否单 Git 仓?"}
  CheckKind -- "是" --> NativeGit["走上游原生单 Git 仓流程"]
  CheckKind -- "否 (聚合根)" --> RegisterAnchor["注册原生 Repo kind=folder 并写入 Sidecar"]
  RegisterAnchor --> DeepScan["深度递归扫描源仓 (maxDepth=10 跳过 .worktrees/构建目录/symlink)"]
  DeepScan --> StaticPool["写入 Sidecar discoveredRepos 静态索引池 (不挂全量监听)"]
  RegisterAnchor --> ReverseScan["10层扫描 <root>/.worktrees/* 反推存量容器 (保留受管0仓 仅清孤儿空壳)"]
  ReverseScan --> EnsureDefault["确保置顶默认虚拟空间 (isDefault=true 不可删改名)"]

  EnsureDefault --> WorkspaceType{"用户操作空间类型"}
  WorkspaceType -- "默认 / 命名虚拟空间" --> VirtualRoot["工作目录直接指向聚合根 rootPath"]
  VirtualRoot --> SuppressWatch["抑制整根递归文件监听与 Git 自动升级探测"]
  SuppressWatch --> DegradePanel["右侧 Source Control / Checks 平滑降级为空态"]

  WorkspaceType -- "新建物理多仓容器" --> PickRepos["按业务域分组选仓 (0..N 仓 + 可选 SpecHub)"]
  PickRepos --> PreFlight["路径安全校验 + 锁占分支前置预检"]
  PreFlight --> Materialize["在 <root>/.worktrees/<name>/ 检出子仓 (复用已有分支 关闭 linkLooseFiles)"]
  Materialize --> ProjectMeta["写入 .orca-task-folder.json 与原生 WorktreeMeta (含身份与 branchCreatedByOrca)"]
  ProjectMeta --> BroadcastSync["更新 Authorized Roots 并双通道广播刷新"]
  BroadcastSync --> NativeReuse["复用终端池 / TaskFolderUnifiedSourceControl (含 PR 徽章) / 全链路 Diff"]
```

### 3.2 容器创建、热插拔、环境注入与防 TOCTOU 安全卸载时序

```mermaid
sequenceDiagram
  actor User as 用户
  participant UI as Renderer (Shell / Picker / GuardDialog)
  participant Client as ArbiterWorkspaceClient (local IPC / runtime RPC)
  participant Ops as ContainerOps & UnmountGuard (Mutex Lock)
  participant Git as Git & Filesystem
  participant Broadcaster as Store / AuthRoots / Notifier
  participant PTY as Terminal (Local/Daemon/Remote)

  rect rgb(235, 245, 255)
    Note over User,PTY: 正常链路：前置预检 -> 创建物理容器 -> 终端注入
    User->>UI: 勾选子仓与分支模板确认创建
    UI->>Client: createPhysicalWorkspace(executionHostId, ...)
    Client->>Ops: 获取 hostId::repoId 互斥锁，校验容器名与 realpath Containment
    Ops->>Git: Pre-flight 并发检查 git worktree list 分支锁占
    alt 任一目标分支已在其他 worktree 检出
      Ops-->>UI: 修改磁盘前整批拒绝并返回冲突明细
    else 预检通过
      Ops->>Git: 检出子仓 (本地/远端已有分支标记 branchCreatedByOrca=false 新建标记 true)
      Ops->>Broadcaster: 写入 .orca-task-folder.json / WorktreeMeta / Sidecar 并更新 AuthorizedRoots
      Broadcaster-->>UI: 推送 worktreesChanged / workspaceMetadataSet / runtime.notifyArbiterWorkspacesChanged(...)
    end
    User->>PTY: 在物理容器内新建终端
    PTY->>Client: 组装 PTY Env (Local/Daemon/Runtime/WSLENV)
    Client-->>PTY: 注入 ARBITER_ROOT_PROJECT_DIR / ARBITER_WORKTREE_REPOS / ARBITER_SPEC_ROOT
  end

  rect rgb(238, 250, 240)
    Note over User,PTY: 异步刷新链路：运行中子仓热挂载
    User->>UI: 点击热挂载子仓
    UI->>Client: attachSubRepos(worktreeId, executionHostId, selection)
    Client->>Ops: 获取 hostId::worktreeId 互斥锁，检出新子仓 (不中断已有 PTY)
    Ops->>Broadcaster: 更新 WorktreeMeta.taskFolderMembers，复位 emptyCleanupState='active'，失效 allowed-roots-cache
    Broadcaster-->>UI: 经 ProcessRuntimeNotifier (本地 IPC) / runtime.clientEvents.subscribe (远端) 推送变更
    UI-->>User: 左侧已挂子仓、TaskFolderUnifiedSourceControl 与全链路 Diff (含 branchDiff/commitDiff) 即时刷新
  end

  rect rgb(255, 242, 238)
    Note over User,PTY: 异常与防 TOCTOU 阻断链路：预检摘要 + 身份校验 + 末会话退出清理
    User->>UI: 触发单仓卸载或右键删除物理容器
    UI->>Client: precheckDetachSubRepo / precheckRemoveContainer
    Client->>Ops: 全仓原子预检 (含无 upstream 基准回退与 base_ref_missing 拦截) 并生成 SHA-256 precheckDigest
    Ops-->>UI: 返回明细与 precheckDigest (存在脏改/未推送/基准缺失/残留则 blocked=true)
    UI->>User: 打开 ArbiterUnmountGuardDialog 展示阻断明细并请求确认
    User->>UI: 确认执行 (携带 precheckDigest 与 force)
    Client->>Ops: 获取互斥锁并在锁内重算并比对 precheckDigest
    alt 预检期间状态变化 (digest 不匹配)
      Ops-->>UI: 返回 precheck_stale 与最新阻断明细，要求刷新二次确认
    else digest 一致
      Ops->>Git: 校验 realpath / gitdir / inode 身份，执行 remove 并仅对 branchCreatedByOrca=true 且非受保护分支安全回收
      Ops->>Ops: 若剩余 0 仓且存在活跃会话 (PTY/结构化会话)，置 emptyCleanupState='pending_cleanup' 保留目录
      PTY-->>Ops: 末会话退出经桌面/独立 orcad 共享生命周期挂载的 ArbiterPendingCleanupObserver 触发锁内复核并清理空目录
      Ops->>Broadcaster: 调用 runtime.notifyArbiterWorkspacesChanged(...) 广播刷新所有关联视图
    end
  end
```

### 3.3 工作空间与子仓挂载状态机

```mermaid
stateDiagram-v2
  [*] --> DefaultPinned : 导入聚合根自动补齐默认空间
  DefaultPinned : 默认虚拟空间 (置顶 不可删改名 共享根目录)

  [*] --> NamedVirtual : 新建命名虚拟空间
  NamedVirtual : 命名虚拟空间 (共享根目录 仅记录会话归属)
  NamedVirtual --> [*] : 删除仅移除记录 (不触碰磁盘与 Git)

  [*] --> ManagedZeroRepo : 新建 0 仓物理容器 (emptyCleanupState=active)
  ManagedZeroRepo : 受管 0 仓容器 (跨重启保留 不视作孤儿空壳)
  ManagedZeroRepo --> Mounted : 热挂载首批子仓
  ManagedZeroRepo --> [*] : 用户显式删除物理容器

  [*] --> StaticIndexed : 递归扫描入池
  StaticIndexed : 静态源仓候选 (仅存 Sidecar 不挂后台监听)
  StaticIndexed --> Attaching : 新建物理容器或运行中热挂载
  Attaching --> Mounted : 检出成功并投影至 taskFolderMembers
  Attaching --> StaticIndexed : 检出失败仅回滚本轮新增项

  Mounted : 已挂载子仓 (纳入 AuthorizedRoots 与全链路 Diff)
  Mounted --> PrecheckBlocked : 触发卸载/删容器且存在脏改/未推送/残留或 precheck_stale
  PrecheckBlocked --> Mounted : 用户取消操作
  PrecheckBlocked --> Detaching : 持最新 precheckDigest 确认执行
  Mounted --> Detaching : 预检干净且摘要一致直接卸载

  Detaching --> StaticIndexed : 单仓移除 (身份校验通过 + 按资格安全回收分支)
  Detaching --> PendingEmptyCleanup : 末仓卸载且容器存在活跃会话或被占句柄
  PendingEmptyCleanup : 待清理空容器 (保留目录保活终端 CWD 支持再次热挂)
  PendingEmptyCleanup --> Attaching : 期间再次热挂载子仓 (复位 active)
  PendingEmptyCleanup --> EmptyContainerCleaned : 末会话退出 / 重启自检确认无会话且无残留
  Detaching --> EmptyContainerCleaned : 末仓卸载且无活跃会话与非忽略残留
  EmptyContainerCleaned : 空容器目录已清理
```

---

## 4. 关键设计决策

### 4.1 独立模块目录与上游最小接缝清单

#### 新增独立专属目录

- `src/shared/arbiter/`
  - `types.ts`：聚合根配置、SpecHub 双模式、分支模板、工作空间扩展模型（含 `emptyCleanupState`、`branchOrigin`、`identityOrigin`）、安全预检明细与 `precheckDigest` 类型。
  - `branch-template.ts`：分支命名模板解析、`{slug}`/`{change_id}`/`{repo}` 替换与空占位符折叠清理（跨端共用）。
  - `domain-group.ts`：跨平台相对路径归一化与一级业务域分组提取、关键词过滤排序函数。
  - `env.ts`：`ARBITER_*` 环境变量键名常量与 `ARBITER_WORKSPACE_TERMINAL_ENV_KEYS` 剥离集合。
  - `ipc-contract.ts`：`arbiterWorkspaces:*` 全量 IPC 与 Runtime RPC 契约类型（统一含 `executionHostId`）。
  - `rpc-params.ts`：`arbiterWorkspaces.*` 全部 Runtime RPC 方法的 `lazyZodSchema` 参数 Schema，供主机分发器与 RPC 参数目录生成器索引。
- `src/main/arbiter/`
  - `arbiter-workspace-store.ts`：基于 `AtomicSnapshotWriter` 的 Profile 级 Sidecar 持久化与事件订阅（宿主机独立自治）。
  - `path-safety.ts`：容器名单路径段校验、Windows 保留设备名/尾部空格点拦截、大小写碰撞检测、`.worktrees`/checkout `realpath` containment 及零信任入参查找。
  - `worktree-mutex.ts`：按 `hostId::repoId` 与 `hostId::worktreeId` 隔离的异步互斥队列，串行化扫描、建树、热插拔与卸载删除。
  - `source-repo-scanner.ts`：10 层深度递归静态源仓扫描器与并发默认分支探测。
  - `worktrees-reverse-scanner.ts`：`<root>/.worktrees/*` 10 层深度存量物理容器反推与孤儿/待清理空壳清理器。
  - `unmount-guard.ts`：逐仓原子卸载预检（含无 upstream 基准回退与缺失阻断）、`precheckDigest` 计算与重验、`gitdir`/`inode`/realpath 身份校验、活跃会话检测（`hasLiveSessionsForWorktree`）与受保护分支安全回收。
  - `container-ops.ts`：0 至 N 仓物理容器创建、建树前分支锁占预检、已有分支复用（追踪 `branchCreatedByOrca` 与 `baseOid`）、运行中子仓热插拔、`removePhysicalContainer` 与延迟空容器清理。
  - `pending-cleanup-observer.ts`：统一订阅 Local/Daemon/Runtime PTY 与结构化 Agent 会话退出事件的末会话延迟清理观察器（250ms per-worktree 防抖，互斥锁内复核删除 `pending_cleanup` 空容器，提供 `dispose()` 退订）。
  - `terminal-env.ts`：按 `worktreeId` 解析 `ARBITER_*` 注入键值及 WSL 跨界路径映射。
  - `ipc-handlers.ts`：注册桌面 `arbiterWorkspaces:*` IPC 处理器，并经公开方法 `runtime.notifyArbiterWorkspacesChanged` 联动多链路广播与授权缓存刷新。
- `src/main/runtime/rpc/methods/arbiter/arbiter-workspace-methods.ts`：实现远端 Runtime `orcad` 的 `arbiterWorkspaces.*` RPC 方法（绑定 `src/shared/arbiter/rpc-params.ts` Schema，在 `DEFAULT_LAZY_RPC_METHOD_GROUPS` 按 `'arbiterWorkspaces.'` 前缀延迟加载并纳入 `ALL_RPC_METHODS`，强制本地执行语义，绝不二次中继 `ssh:`）。
- `src/preload/api/arbiter/arbiter-workspaces-bridge.ts`：Preload `window.api.arbiterWorkspaces` 桥接实现。
- `src/renderer/src/arbiter/`
  - `runtime/arbiter-workspace-client.ts`：统一客户端路由器（`local` 走 `window.api.arbiterWorkspaces`，`runtime:<envId>` 走 `callRuntimeRpc`，`ssh:` fail-closed 拦截提示）。
  - `store/use-arbiter-workspace-store.ts`：独立订阅与缓存 Sidecar 快照，不修改主 Store 结构。
  - `sidebar/ArbiterSidebarShell.tsx`、`ArbiterAggregateProjectSection.tsx`、`ArbiterPhysicalWorkspaceSubRepos.tsx`、`ArbiterSidebarSettingsToggle.tsx`：左侧可切换三级目录树外壳、顶栏导入/切换入口、已挂载子仓快捷区及设置页开关组件。
  - `dialogs/ArbiterRepoPickerDialog.tsx`、`ArbiterProjectSettingsDialog.tsx`、`ArbiterUnmountGuardDialog.tsx`：统一选仓（含冲突分支微调）、项目设置与防 TOCTOU 逐仓预检确认弹窗。

#### 上游薄接缝精确清单（随定制分支单独提交，便于按 `upstream/main` 变基）

| 上游文件路径                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 接缝职责                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 改动约束                                 |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- |
| `src/main/ipc/register-core-handlers/register-core-handlers.ts`、`src/main/runtime/rpc/methods/lazy-rpc-method-groups.ts` & `src/main/runtime/rpc/methods/rpc-method-registry.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | 注册本地 IPC `registerArbiterWorkspaceHandlers`；在 `DEFAULT_LAZY_RPC_METHOD_GROUPS` 新增 `group(['arbiterWorkspaces.'], async () => (await import('./arbiter/arbiter-workspace-methods')).ARBITER_WORKSPACE_METHODS)` 并将其纳入 `ALL_RPC_METHODS`（确保独立 `orcad` 通过默认 eager+lazy 组可路由命中且保持 `lazy-rpc-method-registry.test.ts` 分区一致）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 3 处注册调用                             |
| `src/preload/index.ts` & `src/preload/api-types.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 注册 `arbiterWorkspacesApi` 到 `window.api.arbiterWorkspaces`（含返回退订函数的 `onChanged`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 2 处导出/类型挂载                        |
| `src/main/ipc/worktrees/listing/folder-workspace-catalog.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | 列出 `kind: 'folder'` 聚合根工作区前执行默认虚拟空间补齐（置顶 `"默认"`）与 `.worktrees/*` 幂等反推                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 1 处前置同步调用                         |
| `src/main/ipc/worktrees/metadata/register-worktree-metadata-handlers.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             | 禁止修改聚合根默认虚拟空间 `displayName`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           | 1 处守卫拦截                             |
| `src/main/ipc/worktrees/removal/remove-folder-workspace.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 物理容器删除委托 `ArbiterContainerOps` 执行 `precheckDigest`/身份校验与延迟清理（替代硬拒非 `'creation'` 的通用 companion cleanup）；命名虚拟空间跳过磁盘/Git                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 1 处委托调用                             |
| **末会话退出监听与双栖生命周期接缝**（`src/main/runtime/terminal/lifecycle/pty-exit-lifecycle.ts`、`src/main/runtime/terminal/lifecycle/floating-session-liveness.ts`、`src/main/memory/pty-registry.ts`、`src/main/orcad/host-runtime/orcad-runtime-attachments.ts`、`src/main/startup/runtime-startup/main-process-runtime-service.ts`，复用 `onStructuredAgentSessionHostChanged` / `StructuredAgentSessionHost.subscribeStatus`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `OrcaRuntimeWithOnPtyExit` 新增进程内 `onAnyPtyExit`（覆盖 Local/Daemon/Runtime PTY）；`pty-registry.ts` 新增 `onPtyUnregistered`；结构化会话复用 Host 注册与状态流订阅。按既有 `wireGitHubIssueLinkTitleFill` 模式，在 `attachOrcadRuntimeServices`（经 `core-runtime-activation.ts` 同时覆盖桌面后台进程与独立 `orcad`）与 `initializeMainProcessRuntime`（覆盖进程内桌面含无窗口状态）分别挂载 `createArbiterPendingCleanupObserver` 并由 `registerCleanup(() => observer.dispose())` 统一释放                                                                                                                                                                                                                                                                                                                                                                                                                                  | 轻量化监听器与 2 处共享生命周期挂载      |
| **`arbiterWorkspacesChanged` 事件全端推送与公开通知方法接缝**（`src/shared/remote-runtime/session-graph/runtime-client-events.ts`、`src/main/runtime/workspaces/catalog/runtime-workspace-change-events.ts`、`src/main/bots/team-share/teammate-client-events.ts`、`src/main/window/runtime-notifier/process-runtime-notifier.ts`、`src/renderer/src/runtime/rpc/subscriptions/runtime-client-events.ts`、`src/renderer/src/hooks/ipc-events/runtime-events/runtime-client-window-events.ts`）                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | `RuntimeClientEvent` 联合类型新增 `arbiterWorkspacesChanged`；`RuntimeWorkspaceChangeEvents` 参照 `notifyAutomationsChanged` 新增公开方法 `notifyArbiterWorkspacesChanged(payload?: { repoId?: string; worktreeId?: string }): void`（内部调用 `protected this.emitClientEvent`）；`TEAMMATE_CLIENT_EVENT_DECISIONS` 补充 `'drop'`；`ProcessRuntimeNotifier` 转发为 IPC `arbiterWorkspaces:changed`；远端渲染端经 `runtime.clientEvents.subscribe`、`ready` 重连刷新与 `emitRuntimeClientWindowEvent` 派发（由 `registerRuntimeClientIpcBridge` 统一管理重连与 `stop()` 退订）                                                                                                                                                                                                                                                                                                                                                     | 仅新增事件分支与 1 个公开通知方法        |
| `src/main/runtime/workspaces/task-folder/plain-folder-task-folder.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 增加 `disableLooseFileSymlinks?: boolean` 支持，聚合根下跳过 `linkLooseFiles`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 1 处布尔条件                             |
| `src/main/ipc/worktrees/listing/lazy-folder-repo-git-upgrade.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `isFolderRepoGitUpgradeCandidate` 排除已注册 Arbiter 聚合根，禁止非 Git 根被定时扫描升级为 Git 仓库                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | 1 处条件过滤                             |
| `src/main/ipc/filesystem/watchers/filesystem-watcher-handlers.ts` & `src/main/runtime/files/watch/file-watches.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | 当目标路径为 Arbiter 非 Git 聚合根且无活动物理容器时，抑制整根 `@parcel/watcher` 递归监听并返回静默空柄                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | 2 处前置拦截                             |
| `src/main/ipc/filesystem/access/filesystem-allowed-roots.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `getAllowedRoots` 补充 `worktreeMeta[*].taskFolderMembers[*].checkoutPath` 与 `main_direct` 模式下 `specHub.path`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | 1 处白名单扩充                           |
| **全链路 Diff（`diff` / `branchDiff` / `commitDiff`）与 Runtime RPC Schema 闭合接缝**（`src/shared/rpc-contract/source-control/git-core-params.ts`、`src/shared/rpc-contract/rpc-params-catalog.generated.ts`、`src/preload/api/source-control/git-inspection-api.ts`、`src/preload/api/source-control/git-bridge.ts`、`src/main/ipc/filesystem/source-control/filesystem-git-diff-handlers.ts`、`src/main/runtime/rpc/methods/source-control/git/git-diff-methods.ts`、`src/main/runtime/integrations/git/runtime-git-diff-commands.ts`、`src/main/runtime/integrations/git/runtime-git-command-target.ts`、`src/main/runtime/files/file-command-host.ts`、`src/main/runtime/construction/runtime-file-command-state.ts`、`src/main/runtime/construction/runtime-repository-command-state.ts`、`src/main/runtime/workspaces/workspace-file-session-targets.ts`、`src/renderer/src/runtime/source-control/git/runtime-git-diff-client.ts`、`src/renderer/src/web/preload-api/git/web-git-api.ts`、`src/renderer/src/components/editor/loading/useEditorPanelDiffContentLoader.ts`、`src/renderer/src/components/editor/combined-diff/load-sections/fetch-combined-diff-section.ts`） | 为 `GitDiff`、`GitBranchDiff`、`GitCommitDiff` 共享 Zod Schema 补充 `taskFolderWorktreeId: z.string().min(1).optional()` 并重生成 `rpc-params-catalog.generated.ts`；在 `runtime-file-command-state.ts`、`runtime-repository-command-state.ts`、`file-command-host.ts` 等整条链路扩展并双参透传 `resolveRuntimeGitTarget(worktreeSelector, taskFolderWorktreeId?)`。渲染端保留 `worktreeId: file.worktreeId` 并透传成员 `checkoutPath` 与 `taskFolderWorktreeId`：本机 IPC 以成员 `checkoutPath` 读取并校验；远端 `git.diff`/`git.branchDiff`/`git.commitDiff` 与 `web-git-api.ts` 在成员模式固定发送 `worktree: 'path:' + checkoutPath` + `taskFolderWorktreeId`（消除多子仓同名文件歧义），宿主侧存在 `taskFolderWorktreeId` 时强制要求 `worktreeSelector` 为 `path:<checkoutPath>` 且匹配 `findCompanionGitMember(store, taskFolderWorktreeId, memberPath)`（不匹配则 fail-closed 拒绝，绝不回退 `resolveGitWorktreeSelector`） | 仅补齐双参透传、成员路径协议与目录重生成 |
| `src/main/ipc/pty/spawn/spawn-options-assembly.ts`、`src/main/runtime/terminal/launch/terminal-workspace-scope.ts`、`src/main/pty/shell-startup/wsl-orca-env.ts` 及 6 处剥离清单                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | 注入与清除 `ARBITER_*` 环境变量（Local/Daemon/Runtime/WSL 透传）；在 `inherited-orca-identity-env.ts`、`spawn-env-deletions.ts`、`daemon/pty-subprocess/spawn-environment.ts`、`local-pty-launch-context.ts`、`hook-orca-cli-env.ts`、`structured-session-child-env.ts` 引入 `ARBITER_WORKSPACE_TERMINAL_ENV_KEYS`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | 仅追加常量数组与 helper 调用             |
| `src/renderer/src/components/sidebar/index.tsx` & `AddProjectMenuOpenContent.tsx`（及 `launch-add-project-menu-action.ts`）& `ExperimentalPane.tsx`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `sidebar/index.tsx` 按 `sidebarEnabled` 切换 `<ArbiterSidebarShell />` 与原生 `<WorktreeListGate />`；项目菜单挂载「导入聚合根目录（多仓）」；`ExperimentalPane.tsx` 挂载 `<ArbiterSidebarSettingsToggle />` 保证双向开关可达                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      | 3 处条件渲染与菜单入口                   |
| `src/renderer/src/components/sidebar/workspace-actions/deletion/delete-worktree-flow.ts` & `use-original-folder-project.ts`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | 右键/快捷键删除命中 Arbiter 默认空间拦截提示，命中物理多仓容器路由至 `precheckRemoveContainer` + `<ArbiterUnmountGuardDialog />` 确认流；`use-original-folder-project.ts` 对聚合根虚拟空间返回 `null`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | 2 处条件分支拦截                         |

---

### 4.2 模型投影、数据库 DDL 与 Sidecar 存储设计

- **数据库 DDL**：**无**（严格禁止修改 `profile-state.db` 表结构、迁移脚本或 `PersistedState` Schema）。
- **Sidecar 文件路径**：`path.join(path.dirname(getDataFile()), 'orca-arbiter-workspaces.json')`，每个执行宿主（本机或远端 `orcad`）独立维护自身 Profile Sidecar，通过 `AtomicSnapshotWriter` 串行原子落盘。

#### 原生模型投影映射表

| Arbiter 领域概念        | Orca 原生投影载体                                              | 关键投影字段与语义                                                                                                                                                                                                     |
| ----------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 聚合根项目              | `Repo` (`kind: 'folder'`) + Sidecar `ArbiterAggregateProject`  | `repo.path` 为聚合根目录；静态源仓**不**批量写入 `store.repos` 或 `Project.members`                                                                                                                                    |
| 默认虚拟空间            | `Worktree`（ID `${repo.id}::${repo.path}`）                    | `isMainWorktree: true`, `displayName: '默认'`, `taskFolderRoot: undefined`, 置顶不可删改名                                                                                                                             |
| 命名虚拟空间            | `Worktree`（ID `${repo.id}::${repo.path}::workspace:${uuid}`） | `isMainWorktree: false`, `taskFolderRoot: undefined`, Sidecar 标记 `kind: 'virtual'`                                                                                                                                   |
| 物理多仓容器（含 0 仓） | `Worktree`（ID `${repo.id}::${repo.path}::workspace:${uuid}`） | `taskFolderId`, `taskFolderRoot: <root>/.worktrees/<name>`, `taskFolderMembers: TaskFolderMemberCheckout[]`, 磁盘写 `.orca-task-folder.json`（`linkedRootEntries: []`），Sidecar 记 `emptyCleanupState` 与成员身份来源 |

#### 实体关系图（ER）

```mermaid
erDiagram
  ORCA_REPO ||--o| ARBITER_PROJECT : "repoId 1:0..1 扩展"
  ORCA_REPO ||--|{ ORCA_WORKTREE_META : "repoId 1:N 原生工作区"
  ORCA_WORKTREE_META ||--o| ARBITER_WORKSPACE_EXT : "worktreeId 1:0..1 扩展"
  ARBITER_PROJECT ||--|{ DISCOVERED_SOURCE_REPO : "静态索引 1:N"
  ARBITER_PROJECT ||--o| SPECHUB_CONFIG : "可选绑定 1:0..1"
  ARBITER_PROJECT ||--|| BRANCH_NAMING_CONFIG : "分支模板 1:1"

  ORCA_REPO {
    string id PK
    string path
    string kind "folder | git"
  }
  ORCA_WORKTREE_META {
    string id PK "repoId::path[::workspace:uuid]"
    string displayName
    string taskFolderId
    string taskFolderRoot
    json taskFolderMembers
  }
  ARBITER_PROJECT {
    string repoId PK
    string rootPath
    json repoBaseBranches "relPath/name -> baseBranch"
    number lastScannedAt
  }
  DISCOVERED_SOURCE_REPO {
    string relPath PK
    string name
    string absPath
    string domainGroup
    string defaultBranch
  }
  SPECHUB_CONFIG {
    string path
    string repoName
    string mode "branch_pr | main_direct"
  }
  BRANCH_NAMING_CONFIG {
    string specHubTemplate
    string codeRepoTemplate
    json repoOverrides
  }
  ARBITER_WORKSPACE_EXT {
    string worktreeId PK
    string kind "virtual | physical"
    boolean isDefault
    string containerName
    boolean createdWithZeroRepos
    string emptyCleanupState "active | pending_cleanup"
    string changeSlug
    string changeId
    json mountedMetaByPath "isSpecHub/baseBranch/baseOid/branchOrigin/identityOrigin"
  }
```

#### Sidecar 存储字段定义表（`orca-arbiter-workspaces.json`）

| 字段名                                 | 类型                                      | 必填 | 默认值                                                                         | 说明                                                                                                                                                                                                                                                |
| -------------------------------------- | ----------------------------------------- | ---- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `schemaVersion`                        | `number`                                  | 是   | `1`                                                                            | Sidecar 数据版本，便于向后兼容读取                                                                                                                                                                                                                  |
| `featureFlags.sidebarEnabled`          | `boolean`                                 | 是   | `true`                                                                         | 是否开启左侧 Arbiter 三级目录树外壳；可在设置页与侧边栏双向切换                                                                                                                                                                                     |
| `featureFlags.disableImplicitSymlinks` | `boolean`                                 | 是   | `true`                                                                         | 聚合根物理容器创建时是否关闭父目录非 Git 隐式全量软链                                                                                                                                                                                               |
| `projects`                             | `Record<string, ArbiterAggregateProject>` | 是   | `{}`                                                                           | 以 `repoId` 为键索引的聚合根扩展配置与静态源仓池                                                                                                                                                                                                    |
| `projects[id].rootPath`                | `string`                                  | 是   | 无                                                                             | 规范化聚合根绝对路径（剥离 Windows `\\?\` 前缀）                                                                                                                                                                                                    |
| `projects[id].specHub`                 | `SpecHubConfig \| null`                   | 否   | `null`                                                                         | 绑定需求总仓配置（`path`, `repoName?`, `mode: 'branch_pr' \| 'main_direct'`）                                                                                                                                                                       |
| `projects[id].branchNaming`            | `BranchNamingConfig`                      | 是   | `{ specHubTemplate: '{slug}', codeRepoTemplate: '{slug}', repoOverrides: {} }` | 项目级与单仓级分支命名模板配置                                                                                                                                                                                                                      |
| `projects[id].repoBaseBranches`        | `Record<string, string>`                  | 是   | `{}`                                                                           | 单仓默认基准分支覆盖映射（优先匹配 `relPath`，回退 `repoName`）                                                                                                                                                                                     |
| `projects[id].discoveredRepos`         | `DiscoveredSourceRepo[]`                  | 是   | `[]`                                                                           | 静态发现源仓列表，仅按需或显式刷新更新，不挂后台监听                                                                                                                                                                                                |
| `workspaces`                           | `Record<string, ArbiterWorkspaceExt>`     | 是   | `{}`                                                                           | 以 `worktreeId` 为键索引的虚拟/物理工作空间扩展元数据                                                                                                                                                                                               |
| `workspaces[id].kind`                  | `'virtual' \| 'physical'`                 | 是   | 无                                                                             | 二元空间类型标识                                                                                                                                                                                                                                    |
| `workspaces[id].isDefault`             | `boolean`                                 | 是   | `false`                                                                        | 默认虚拟空间固定 `true`                                                                                                                                                                                                                             |
| `workspaces[id].containerName`         | `string`                                  | 否   | 无                                                                             | 物理容器单段目录名（位于 `<root>/.worktrees/<containerName>`）                                                                                                                                                                                      |
| `workspaces[id].createdWithZeroRepos`  | `boolean`                                 | 否   | `false`                                                                        | 标记用户显式创建的 0 仓受管容器，防止反推误删                                                                                                                                                                                                       |
| `workspaces[id].emptyCleanupState`     | `'active' \| 'pending_cleanup'`           | 否   | `'active'`                                                                     | `pending_cleanup` 表示末仓已卸载但存在活跃会话/占用句柄，待会话结束后清理空目录                                                                                                                                                                     |
| `workspaces[id].subRepoMeta`           | `Record<string, MountedSubRepoMeta>`      | 否   | `{}`                                                                           | 按 `relPath` 记录 `isSpecHub`、`baseBranch`、`baseOid`（建树/热挂时 `rev-parse` 解析并持久化的基准提交 OID）、`baseOrigin`、`branchOrigin`（`created \| reused-local \| reused-remote \| recovered`）与 `identityOrigin`（`creation \| recovered`） |

---

### 4.3 深度递归源仓发现、业务域分组与 `.worktrees/*` 存量反推

#### 深度递归源仓扫描算法（`source-repo-scanner.ts`）

1. **根路径安全检查**：对 `rootPath` 执行 `path.resolve` 并剥离 Windows `\\?\` 长路径前缀；若规范化后等于 `os.homedir()` 或属于受保护用户目录（`$HOME/Desktop` 等），直接拒绝自动扫描并返回空结果与保护提示。
2. **遍历与过滤规则**：
   - 递归深度上限：**10 层**（`depth > 10` 立即剪枝）；取消 100 仓截断上限（安全保护上限 2000 仓、超时预算 15s）。
   - 忽略目录集合（固定全跳过）：`.git`、`.worktrees`、`node_modules`、`target`、`dist`、`build`、`out`、`.next`、`.nuxt`、`.turbo`、`.cache`、`vendor`、`__pycache__`、`venv`、`.venv`、`.idea` 以及全部 `name.startsWith('.')` 的隐藏目录。
   - 严禁跟随目录符号链接（`dirent.isSymbolicLink()` 直接跳过）。
   - 对每个候选目录检查 `fs.lstat(path.join(dir, '.git'))`：
     - `.git` 为**目录**（`stat.isDirectory()`）：登记为合法源仓库，并停止向其子目录递归（不扫入嵌套 submodule/测试目录）。
     - `.git` 为**文件**（worktree 或 submodule 指针）：视为仓库边界停止递归，**不登记**为源仓库。
3. **默认分支探测与业务域分组**：
   - 采用最大 **8 并发**执行默认分支探测（优先复用上一次缓存值）：依次检查 `git symbolic-ref --quiet refs/remotes/origin/HEAD` 去前缀 -> 本地 `refs/heads/master` -> 本地 `refs/heads/main` -> 当前非 detached `HEAD` -> 兜底 `'main'`。
   - 业务域分组标签计算与筛选排序伪代码：

```text
// 业务域分组标签生成（domain-group.ts）
rel = normalizeSlashes(path.relative(rootPath, absRepoPath))
parts = rel.split('/').filter(Boolean)
domainGroup = parts.length >= 2 ? parts[0] : '根目录'

// 列表查询筛选与排序（ArbiterRepoPickerDialog）
filtered = discoveredRepos.filter(r => {
  q = query.trim().toLowerCase()
  return !q || r.name.toLowerCase().includes(q)
            || r.relPath.toLowerCase().includes(q)
            || r.domainGroup.toLowerCase().includes(q)
})
sorted = filtered.sort((a, b) => {
  if (a.domainGroup !== b.domainGroup) {
    if (a.domainGroup === '根目录') return -1
    if (b.domainGroup === '根目录') return 1
    return a.domainGroup.localeCompare(b.domainGroup)
  }
  return a.relPath.localeCompare(b.relPath)
})
```

#### `.worktrees/*` 存量容器自动反推算法（`worktrees-reverse-scanner.ts`）

1. 在聚合根加载或手动刷新时扫描 `<rootPath>/.worktrees` 下所有一级目录（跳过隐藏目录、符号链接与非目录项）。
2. 对每个容器目录向下扫描**最大 10 层**（与前向源仓扫描 `MAX_SCAN_DEPTH = 10` 及相对路径镜像布局完全对齐，单容器保护上限 200 仓），复用同一套忽略目录与不跟随符号链接规则；发现 `<dir>/.git` 时按如下优先级反推源仓、分支与身份信息：
   - 若 `.git` 为文件，解析首行 `gitdir: <target>`，沿祖先查找名为 `.git` 的目录取其父目录作为 `originRepoPath`；
   - 回退执行 `git -C <dir> rev-parse --git-common-dir`（若末段为 `.git` 取其父目录）；
   - 执行 `git -C <dir> rev-parse --abbrev-ref HEAD` 读取当前分支名，记录 `gitdirPath` 与 `.git` 文件 `stat.ino`（`gitMarkerInode`），并在 Sidecar 标记 `identityOrigin: 'recovered'`、`branchCreatedByOrca: false`、`branchOrigin: 'recovered'`（绝不伪造 `'creation'`）。
3. **受管 0 仓容器 vs 孤儿空壳区分规则**：
   - 若容器内存在 0 个 Git 子仓，先检查其是否已被受管记录为活跃 0 仓容器（命中 `Sidecar.workspaces[*].emptyCleanupState === 'active'` 或命中带有 `id`/`projectId` 的合法受管 `.orca-task-folder.json` 且非 `pending_cleanup`）：**必须保留受管工作区与目录**，绝不自动删除。
   - 若容器属于 `emptyCleanupState === 'pending_cleanup'` 且当前 `hasLiveSessionsForWorktree` 为 `false`，且容器根仅含可忽略文件（`.orca-task-folder.json`、`.DS_Store`、`Thumbs.db`、`.idea`、`.openidea`），则完成延迟空目录清理。
   - 若容器既不在任何受管记录中（无受管 `WorktreeMeta`、Sidecar 与合法 `.orca-task-folder.json`）、又无任何 Git 子仓且仅含上述可忽略文件（未纳管孤儿空壳），自动清理并跳过注册；存在未知业务文件则保留目录。
4. **幂等合并**：按规范化 `taskFolderRoot` 路径匹配现有 `WorktreeMeta` 与 Sidecar `workspaces`，保留既有 `worktreeId`、`displayName`、`createdAt`、会话归属与 `subRepoMeta`（若未记录 `isSpecHub` 则按 `project.specHub` 路径/仓库名自动补齐），写入/更新 `WorktreeMeta.taskFolderMembers` 实现断点续用。

---

### 4.4 物理多仓容器编排、安全边界与跨端环境变量契约

#### 路径安全边界与零信任入参（`path-safety.ts` & `worktree-mutex.ts`）

1. **容器名校验**：`containerName` 必须通过单路径段校验：非空、非 `.`/`..`、不含 `/`、`\`、`:` 及控制字符、不以 `-` 开头、不以空格或 `.` 结尾、UTF-8 ≤ 200 字节、不命中 Windows 保留设备名（`CON`/`PRN`/`AUX`/`NUL`/`COM1..9`/`LPT1..9` 及其带扩展名形式）。
2. **大小写碰撞与 realpath containment**：创建容器前在 `.worktrees/` 实存目录项与 Sidecar 已登记 `containerName` 中执行大小写无关碰撞检查（`toLowerCase()`）；同时校验 `<root>/.worktrees` 非符号链接、容器目录及各成员 `checkoutPath` 均通过 `assertPathContainedWithoutIntermediateSymlinks` 与 `realpath` containment 校验。
3. **零信任入参约束**：`selectedRelPaths` 仅从当前项目 Sidecar `discoveredRepos`（及 SpecHub）白名单精确查找对应源仓；`detachSubRepo` 的 `memberCheckoutPath` 仅从当前宿主 `WorktreeMeta.taskFolderMembers` 精确匹配，不信任前端直接透传的任意绝对路径。
4. **并发互斥**：`worktree-mutex.ts` 按 `hostId::repoId` 与 `hostId::worktreeId` 串行化 `createPhysicalWorkspace`、`attachSubRepos`、`detachSubRepo`、`removePhysicalContainer` 与 `syncWorktreeContainers`，杜绝并发覆盖 `taskFolderMembers` 或写入冲突。

#### 分支命名模板、Pre-flight 预检与已有分支复用

- **模板选择优先级**：`branchNaming.repoOverrides[relPath]` -> `branchNaming.repoOverrides[repoName]` -> (`isSpecHub ? branchNaming.specHubTemplate : branchNaming.codeRepoTemplate`) -> `'{slug}'`。
- **占位符与空值清理规则**：替换 `{slug}`、`{change_id}`、`{repo}` 并校验 `git check-ref-format`；`change_id` 为空或全空白时，折叠连续 `--` / `__` / `//` 为单个对应分隔符并剥离首尾 `-` / `_` / `/`，若为空则回退至清理后的 `slug`。
- **单仓基准与建树事务语义（`container-ops.ts`）**：
  1. **Pre-flight 阶段（磁盘零变更前）**：对全部选中子仓并发检查源仓可达性与 `git worktree list --porcelain`；若任一子仓的目标分支已在源仓其他 worktree 中被检出锁占，**在修改磁盘前整批拒绝**并一次性返回各仓冲突明细，允许用户在界面调整分支后重试。
  2. **按仓检出与分支复用（Git >= 2.25）**：
     - 本地已存在 `refs/heads/<branch>`（未被他处检出）：直接执行 `git worktree add -- <checkoutPath> <branch>` 复用，记录 `branchCreatedByOrca: false`、`branchOrigin: 'reused-local'`；
     - 本地不存在但远端存在 `refs/remotes/<remote>/<branch>`（先定向 `git fetch --no-tags <remote> <branch>` 8s 超时探测）：执行 `git worktree add --track -b <branch> -- <checkoutPath> <remote>/<branch>` 复用，记录 `branchCreatedByOrca: false`、`branchOrigin: 'reused-remote'`；
     - 均不存在：执行 `git worktree add --no-track -b <branch> -- <checkoutPath> <resolvedBaseRef>` 新建，记录 `branchCreatedByOrca: true`、`branchOrigin: 'created'`；
     - 无论新建或复用，在将成员写入 Sidecar `subRepoMeta` 前执行 `git rev-parse --verify --quiet <resolvedBaseRef>^{commit}` 持久化 `baseOid`（若仅解析分支名失败则回退 `git merge-base HEAD <resolvedBaseRef>`；存量反推成员留空由预检动态走分支回退链），同步写入 `gitdirPath`、`gitMarkerInode` 与 `gitMarkerIdentityOrigin: 'creation'`。
  3. **异常回滚范围**：仅当执行期发生未预期 IO/Git 错误时，回滚**本轮新创建**的 worktree 目录与 **`branchCreatedByOrca === true`** 的新建分支；绝不删除已有/复用分支，热挂载失败绝不回滚此前已存在的挂载成员。

#### SpecHub 双协同模式

- **`branch_pr`（默认）**：新建物理容器若包含 SpecHub（且为 Git 仓），按 `specHubTemplate` 在 `<root>/.worktrees/<name>/<hubDirName>` 检出并登记 `isSpecHub: true`，`ARBITER_SPEC_ROOT` 指向该 `checkoutPath`。
- **`main_direct`**：不将 SpecHub 挂载进 `.worktrees/<name>/`，`ARBITER_SPEC_ROOT` 直接指向 `specHub.path`，且 `getAllowedRoots` 将 `specHub.path` 纳入授权白名单。

#### IPC 与 Runtime RPC 接口定义（统一支持 `executionHostId`）

> 宿主路由约定：所有方法统一接受 `executionHostId?: ExecutionHostId`（默认 `LOCAL_EXECUTION_HOST_ID`）。桌面本地调 `window.api.arbiterWorkspaces.*`，`runtime:<envId>` 路由至远端 `orcad` 的 `arbiterWorkspaces.*` RPC 方法，裸 `ssh:<connId>` 严格 fail-closed 抛 `SshHostNotServedError`。

| 通道名                                                                               | 入参核心字段                                                                                                                                 | 返回结构                                                                    | 说明                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `arbiterWorkspaces:getSnapshot`                                                      | `{ executionHostId? }`                                                                                                                       | `ArbiterSnapshot`                                                           | 获取全局开关、聚合根扩展配置与工作区扩展映射                                                                                                                                                                                                                                                                    |
| `arbiterWorkspaces:updateGlobalConfig`                                               | `{ executionHostId?, sidebarEnabled?, disableImplicitSymlinks? }`                                                                            | `ArbiterGlobalConfig`                                                       | 切换左侧目录树外壳开关与隐式软链禁用开关                                                                                                                                                                                                                                                                        |
| `arbiterWorkspaces:importAggregateRoot`                                              | `{ executionHostId?, rootPath, displayName? }`                                                                                               | `{ repoId, discoveredCount, recoveredContainers }`                          | 导入聚合根目录、执行首次 10 层扫描与存量反推并建置顶默认空间                                                                                                                                                                                                                                                    |
| `arbiterWorkspaces:rescanSourceRepos`                                                | `{ executionHostId?, repoId }`                                                                                                               | `{ discoveredRepos }`                                                       | 显式重扫聚合根下静态源仓池                                                                                                                                                                                                                                                                                      |
| `arbiterWorkspaces:syncWorktreeContainers`                                           | `{ executionHostId?, repoId }`                                                                                                               | `{ recoveredCount, cleanedEmptyCount }`                                     | 手动触发 10 层 `.worktrees/*` 反推与孤儿/待清理空壳清理                                                                                                                                                                                                                                                         |
| `arbiterWorkspaces:updateProjectConfig`                                              | `{ executionHostId?, repoId, specHub?, branchNaming?, repoBaseBranches? }`                                                                   | `ArbiterAggregateProject`                                                   | 更新 SpecHub 模式、分支模板与单仓基准覆盖                                                                                                                                                                                                                                                                       |
| `arbiterWorkspaces:createVirtualWorkspace`                                           | `{ executionHostId?, repoId, name }`                                                                                                         | `{ worktree }`                                                              | 创建共享根目录的命名虚拟空间                                                                                                                                                                                                                                                                                    |
| `arbiterWorkspaces:previewBranchNames`                                               | `{ executionHostId?, repoId, containerName, changeSlug?, changeId?, selectedRelPaths, includeSpecHub? }`                                     | `{ items: BranchPreviewItem[] }`                                            | 预览各子仓解析后的分支名与目标基准分支                                                                                                                                                                                                                                                                          |
| `arbiterWorkspaces:createPhysicalWorkspace`                                          | `{ executionHostId?, repoId, name, changeSlug?, changeId?, selectedRelPaths, includeSpecHub?, memberBaseBranches?, memberBranchOverrides? }` | `{ worktree, warnings? }`                                                   | 预检容器名与锁占分支后创建 0..N 仓物理容器并关闭隐式软链                                                                                                                                                                                                                                                        |
| `arbiterWorkspaces:attachSubRepos`                                                   | `{ executionHostId?, worktreeId, selectedRelPaths, includeSpecHub?, memberBaseBranches?, memberBranchOverrides? }`                           | `{ worktree, attachedPaths }`                                               | 串行加锁热挂载新子仓并广播多链路刷新                                                                                                                                                                                                                                                                            |
| `arbiterWorkspaces:precheckDetachSubRepo`                                            | `{ executionHostId?, worktreeId, memberCheckoutPath }`                                                                                       | `UnmountPrecheckResult`（含 `precheckDigest`）                              | 单仓卸载前只读预检（SpecHub 保护/脏改/未推送/身份核验）并签发摘要                                                                                                                                                                                                                                               |
| `arbiterWorkspaces:detachSubRepo`                                                    | `{ executionHostId?, worktreeId, memberCheckoutPath, precheckDigest, force?, deleteBranch? }`                                                | `{ worktree \| null, containerCleaned, pendingEmptyCleanup, keptBranches }` | 锁内重验 `precheckDigest` 与身份后卸载；存在活跃会话延迟清理空容器                                                                                                                                                                                                                                              |
| `arbiterWorkspaces:precheckRemoveContainer`                                          | `{ executionHostId?, worktreeId }`                                                                                                           | `ContainerRemovePrecheckResult`（含 `precheckDigest`）                      | 整容器删除前全仓原子预检与非忽略残留文件检查并签发摘要                                                                                                                                                                                                                                                          |
| `arbiterWorkspaces:removePhysicalContainer`                                          | `{ executionHostId?, worktreeId, precheckDigest, force?, deleteBranch? }`                                                                    | `{ removed, keptBranches }`                                                 | 锁内重验 `precheckDigest` 后清理全仓 worktree（按资格删分支）、杀 PTY 与删元数据                                                                                                                                                                                                                                |
| `arbiterWorkspacesChanged`（`RuntimeClientEvent` & IPC `arbiterWorkspaces:changed`） | 事件载荷：`{ repoId?, worktreeId?, executionHostId? }`                                                                                       | `void`（客户端回调）                                                        | 宿主统一经公开方法 `runtime.notifyArbiterWorkspacesChanged({ repoId, worktreeId })` 广播：本地由 `ProcessRuntimeNotifier` 经 IPC `arbiterWorkspaces:changed` 送达 `window.api.arbiterWorkspaces.onChanged`（返回 `() => void`）；远端经 `runtime.clientEvents.subscribe` 与 `emitRuntimeClientWindowEvent` 送达 |

关键接口示例 JSON（创建物理工作区请求与防 TOCTOU 阻断响应）：

```json
// 请求 arbiterWorkspaces:createPhysicalWorkspace
{
  "executionHostId": "local",
  "repoId": "repo-self-dev-01",
  "name": "feat-auth-sync",
  "changeSlug": "feat-auth-sync",
  "changeId": "",
  "selectedRelPaths": ["jianjoe/jianjoe-auth-server", "jianjoe/jianjoe-gateway"],
  "includeSpecHub": true,
  "memberBaseBranches": {
    "jianjoe/jianjoe-gateway": "release/2.4"
  }
}

// 阻断响应 arbiterWorkspaces:precheckDetachSubRepo
{
  "allowed": false,
  "blockedReason": "dirty_or_unpushed",
  "isSpecHub": false,
  "precheckDigest": "sha256:9f2c8d1b4a7e...",
  "items": [
    {
      "memberId": "jianjoe/jianjoe-auth-server",
      "checkoutPath": "/abs/root/.worktrees/feat-auth-sync/jianjoe/jianjoe-auth-server",
      "dirtyFiles": ["src/auth/token.ts"],
      "untrackedFiles": ["notes.tmp"],
      "unpushedCheckStatus": "ok",
      "unpushedBasisKind": "recorded-base-oid",
      "unpushedBasisRef": "refs/remotes/origin/main",
      "unpushedBasisOid": "8e1d9b3c...",
      "unpushedCommits": 2,
      "leftoverFiles": []
    }
  ]
}
```

#### 跨端终端环境变量映射与嵌套剥离契约

| 环境变量名                 | 虚拟空间值                                         | 物理多仓容器值                                                | WSL 透传规则                       |
| -------------------------- | -------------------------------------------------- | ------------------------------------------------------------- | ---------------------------------- |
| `ARBITER_ROOT_PROJECT_DIR` | 聚合根 `rootPath`                                  | 聚合根 `rootPath`                                             | 转 WSL 路径，标记 `/u`             |
| `ARBITER_WORKSPACE_KIND`   | `'virtual'`                                        | `'physical'`                                                  | 标记 `/u`                          |
| `ARBITER_WORKSPACE_NAME`   | `'默认'` 或命名空间名称                            | 容器名 / `displayName`                                        | 标记 `/u`                          |
| `ARBITER_WORKTREE_REPOS`   | 不注入（显式删除）                                 | 逗号分隔已挂载子仓 `checkoutPath`（0 仓时省略）               | 逐项转为 WSL 路径后拼接，标记 `/u` |
| `ARBITER_SPEC_ROOT`        | 若配置 `main_direct` 注入 `specHub.path`，否则省略 | 已挂载 SpecHub `checkoutPath` 或 `main_direct` `specHub.path` | 转 WSL 路径，标记 `/u`             |

- **全链路覆盖**：上述键值由 `src/main/arbiter/terminal-env.ts` 统一解析，分别接入桌面 Local/Daemon PTY（`spawn-options-assembly.ts`）、Runtime/CLI/Remote `orcad`（`terminal-workspace-scope.ts`）与 WSL 透传表（`wsl-orca-env.ts`）。
- **嵌套剥离强制对齐**：`ARBITER_WORKSPACE_TERMINAL_ENV_KEYS` 同时写入 6 处剥离列表（`inherited-orca-identity-env.ts`、`spawn-env-deletions.ts`、`daemon/pty-subprocess/spawn-environment.ts`、`local-pty-launch-context.ts`、`hook-orca-cli-env.ts`、`structured-session-child-env.ts`），确保嵌套子进程、Daemon 重用与 Hook/Chat 子进程不继承过期工作区上下文。

---

### 4.5 运行中子仓热插拔、全链路 Diff 与防 TOCTOU 原子安全卸载守卫

1. **热插拔不断终端与多链路即时刷新**：
   - `attachSubRepos` / `detachSubRepo` 绝不调用 `killAllProcessesForWorktree`，保证同容器内正在运行的终端与 Agent 会话不断开；新创建的终端立即获得最新的 `ARBITER_WORKTREE_REPOS`。
   - 成员变更在工作区互斥锁内落盘 `.orca-task-folder.json`、`WorktreeMeta.taskFolderMembers` 与 Sidecar 后：
     1. 同步更新 `registered-worktree-roots-cache` 并将 `allowed-roots-cache` 置为失效；
     2. 调用 `notifyWorktreesChanged(mainWindow, repo.id)` + `runtime.notifyWorktreesChanged(repo.id)` + `runtime.publishWorkspaceMetadataSet(...)` + `runtime.notifyArbiterWorkspacesChanged({ repoId: repo.id, worktreeId })`；
     3. 驱动左侧树、右侧 `TaskFolderUnifiedSourceControl`（含 `TaskFolderPrStatusBadge` PR/Checks 聚合）、主编辑器全量 Diff 链路与文件读写白名单零重启生效：
        - **契约与双参透传**：`GitDiff` / `GitBranchDiff` / `GitCommitDiff` 共享 Zod Schema 增加可选 `taskFolderWorktreeId` 并经 `pnpm run generate:rpc-params-catalog` 同步写入 `rpc-params-catalog.generated.ts`；在 `runtime-file-command-state.ts`（抽象声明与 `runtimeFileCommandHost`）、`runtime-repository-command-state.ts`（`gitCommands` 转发器）、`file-command-host.ts` 与 `workspace-file-session-targets.ts` 全链路签名扩展并透传 `resolveRuntimeGitTarget(worktreeSelector, taskFolderWorktreeId?)`。
        - **成员精确定位与防错串仓协议**：`useEditorPanelDiffContentLoader.ts` 与 `fetch-combined-diff-section.ts` 在 `diff` / `branchDiff` / `commitDiff` 三条路径均保留 `worktreeId: file.worktreeId`（防止远端 `runtime:` 因 `worktreeId === null` 退化走本机 IPC），同时传入 `worktreePath: taskFolderMember?.checkoutPath ?? worktreePath`、成员相对 `filePath` 及 `options.taskFolderWorktreeId = file.worktreeId`。`runtime-git-diff-client.ts` 本地分支带 `taskFolderWorktreeId` 时以 `context.worktreePath` 读取并透传；远端 RPC 分支及 `web-git-api.ts` 在存在 `taskFolderWorktreeId` 时固定发送 `worktree: 'path:' + checkoutPath` 与 `taskFolderWorktreeId`，消除同一物理容器内多子仓同名文件歧义。
        - **宿主 fail-closed 授权校验**：`workspace-file-session-targets.ts` 的 `resolveRuntimeGitTarget(worktreeSelector, taskFolderWorktreeId?)` 当 `taskFolderWorktreeId` 存在时，强制校验 `worktreeSelector` 必须以 `'path:'` 开头且其解码路径匹配 `findCompanionGitMember(store, taskFolderWorktreeId, memberCheckoutPath)`（否则直接抛错拦截，绝不回退 `resolveGitWorktreeSelector`），校验通过后返回该成员 `checkoutPath` 与 `LOCAL_EXECUTION_HOST_ID`；无 `taskFolderWorktreeId` 时保持既有路由不变。
2. **统一未推送判定算法、防 TOCTOU 预检与 `gitdir`/`inode` 身份核验（`unmount-guard.ts`）**：
   - **SpecHub 保护红线**：单仓卸载若命中 `isSpecHub === true` 且未显式处于整容器删除路径（`allowSpecHub !== true`），直接拦截拒绝（即使传入 `force: true` 也不允许单独卸载 SpecHub）。
   - **单仓与整容器共用的未推送提交判定算法**：`precheckDetachSubRepo` 与 `precheckRemoveContainer` 对每个目标子仓强制调用同一判定函数 `countUnpushedCommitsForMember(checkoutPath, subRepoMeta, sourceRepoDefaultBranch)`：
     1. **存在 upstream**：执行 `git rev-parse --verify --quiet @{u}` 解析 `upstreamOid` 成功 -> 执行 `git rev-list --count @{u}..HEAD`，返回 `{ unpushedCheckStatus: 'ok', unpushedBasisKind: 'upstream', unpushedBasisRef: '@{u}', unpushedBasisOid: upstreamOid, unpushedCommits }`；
     2. **无 upstream（如 `--no-track -b` 新建但未 push 分支）**：按固定优先级解析比较基准提交：
        - (a) Sidecar 持久化的 `subRepoMeta.baseOid`（经 `git cat-file -e <baseOid>^{commit}` 校验对象可达），标记 `unpushedBasisKind: 'recorded-base-oid'`；
        - (b) 成员记录的 `subRepoMeta.baseBranch`（依次校验 `refs/remotes/origin/<baseBranch>` -> `refs/heads/<baseBranch>` -> 裸 `<baseBranch>` via `git rev-parse --verify --quiet <ref>^{commit}`），标记 `unpushedBasisKind: 'member-base-branch'`；
        - (c) 源仓 `defaultBranch`（依次校验 `refs/remotes/origin/<defaultBranch>` -> `refs/heads/<defaultBranch>`），标记 `unpushedBasisKind: 'default-base-branch'`；
          解析得到合法提交 `basisOid` 后执行 `git rev-list --count <basisOid>..HEAD`，返回 `{ unpushedCheckStatus: 'ok', unpushedBasisKind, unpushedBasisRef, unpushedBasisOid: basisOid, unpushedCommits }`；
     3. **基准引用全部缺失或不可解析（fail-closed）**：当分支无 upstream 且上述 (a)/(b)/(c) 全部失败（例如 orphan/detached 分支或基准分支/OID 已被删除）时，**严禁静默按 0 放行**，必须返回 `{ unpushedCheckStatus: 'base_ref_missing', unpushedBasisKind: 'missing', unpushedBasisRef: null, unpushedBasisOid: null, unpushedCommits: null }`，将预检置于阻断态（`allowed: false`，`blockedReason` 含 `'base_ref_missing'`），强制用户核查提交历史或显式传入 `force: true` 确认。
   - **摘要防 TOCTOU**：预检基于每个目标子仓规范化向量 `{ checkoutPath, headOid, statusPorcelainHash, unpushedCheckStatus, unpushedBasisRef, unpushedBasisOid, unpushedCommits }` 与排序后容器根 `leftoverFiles` 生成 `precheckDigest`（SHA-256）；执行卸载或整容器删除时必须在互斥锁内重新计算并比对 `precheckDigest`，若 upstream、基准引用、提交数或工作区状态任一项变化导致摘要不一致，立刻返回 `precheck_stale` 与最新阻断明细，要求前端重展并二次确认。
   - **目录身份强校验**：卸载前强制核验 (a) `checkoutPath` 位于 `realpath(taskFolderRoot)` 内且无中间 symlink（`assertPathContainedWithoutIntermediateSymlinks`）；(b) 实时 `git rev-parse --git-dir` 精确等于记录的 `gitdirPath`；(c) `.git` 标记 `stat.ino` 匹配记录的 `gitMarkerInode`（无论是新建 `'creation'` 还是反推 `'recovered'` 均可正常校验）。任意失配抛出 `identity_mismatch` 保留现场目录防误删外部替换目录。
   - **全仓原子预检（整容器删除）**：合并 `WorktreeMeta.taskFolderMembers` 与 10 层磁盘扫描结果，一次性对全部子仓执行上述 `status --porcelain -uall` 与 `countUnpushedCommitsForMember` 检查，并扫描容器根目录残留文件（仅忽略 `.orca-task-folder.json`、`.DS_Store`、`Thumbs.db`、`.idea`、`.openidea`），任意子仓存在脏改/未推送/`base_ref_missing` 或目录存在残留项即整体中止。
3. **分支删除资格、末会话退出订阅接缝与延迟清理**：
   - **分支删除默认值与资格**：`deleteBranch` 默认遵循 `existingMeta.preserveBranchOnDelete !== true`（即未要求保留时默认清理），但**必须同时满足以下全部条件**才执行删除：
     1. `member.branchCreatedByOrca === true`（复用已有本地/远端分支与存量反推成员默认不删除）；
     2. `checkedOutBranch === member.branch`（工作区当前仍检出该分支）；
     3. 不在受保护分支集合内（`main`、`master`、`develop`、`dev`、`preview`、`beta`、`HEAD`、源仓 `defaultBranch`、成员 `baseBranch` 及其去远端前缀短名、以及 `git worktree list --porcelain` 中他处仍检出的分支）。
        满足资格时，非 `force` 仅用 `git branch -d`（未合入自动保留），仅 `force: true` 用 `git branch -D`；所有未删分支记入 `keptBranches`。
   - **活跃会话检测与末会话退出清理观察器（`pending-cleanup-observer.ts`）**：卸载最后一个子仓后，先调用 `hasLiveSessionsForWorktree`（聚合 `runtime.listTerminals(..., { requireFreshPtyLiveness: true })`、`provider.listProcesses`、`listRegisteredPtys` 与 `listStructuredSessionsForWorktree`）：
     - 若存在活跃 PTY 或结构化 Agent 会话：保留容器目录与空 `.orca-task-folder.json` 避免 Windows 句柄占用失败或 POSIX deleted CWD，置 `emptyCleanupState = 'pending_cleanup'`，返回 `{ containerCleaned: false, pendingEmptyCleanup: true }`。
     - **末会话退出自动清理订阅接缝（`createArbiterPendingCleanupObserver`）**：按既有 `wireGitHubIssueLinkTitleFill` 模式，分别挂载于 `attachOrcadRuntimeServices`（`src/main/orcad/host-runtime/orcad-runtime-attachments.ts`，由 `core-runtime-activation.ts` 同时覆盖桌面后台进程与独立 `orcad`）及 `initializeMainProcessRuntime`（`src/main/startup/runtime-startup/main-process-runtime-service.ts`，覆盖进程内桌面含无窗口状态），并通过 `registerCleanup(() => observer.dispose())` 统一销毁监听与定时器，同时覆盖四类会话退出信号：
       1. Local PTY、Daemon PTY 与 Runtime PTY：通过 `runtime.onAnyPtyExit(({ ptyId, worktreeId }) => scheduleCheck(worktreeId))` 捕获全部经 `OrcaRuntimeWithOnPtyExit.onPtyExit` 与 `pruneDisconnectedPtyRecords` 退出的终端，并辅以 `pty-registry.onPtyUnregistered((entry) => scheduleCheck(entry.worktreeId))` 兜底覆盖无 Runtime 图记录时由 `clearProviderPtyState` -> `unregisterPty` 触发的清理；
       2. 结构化 Agent 会话：通过 `onStructuredAgentSessionHostChanged` 跟踪当前 `StructuredAgentSessionHost`，挂载 `host.subscribeStatus({ id: 'arbiter-pending-cleanup', emit })` 监听会话移除/撤销活跃态事件（`closeSession` 触发的 `revokeLive`/`close` 与终态投影），通过 `host.deps.store.getConversation(sessionId)?.location.workspaceId` 解析 `worktreeId` 并调度复核。
     - **防抖与锁内安全清理**：收到任一匹配处于 `emptyCleanupState === 'pending_cleanup'` 的 `worktreeId` 退出信号后，按 `worktreeId` 启动 250ms 防抖调度；在 `worktree-mutex` 互斥锁内再次核验目标工作区仍为 `pending_cleanup`、`taskFolderMembers.length === 0`、`hasLiveSessionsForWorktree === false` 且容器目录仅含可忽略文件后执行空目录移除，清理工作区元数据并调用 `runtime.notifyArbiterWorkspacesChanged({ repoId, worktreeId })`；若期间用户再次热挂子仓则立即取消待清理状态并恢复 `emptyCleanupState = 'active'`；如遇 Windows 外部进程占锁（`EBUSY`/`EPERM`），保持 `pending_cleanup` 等待下一次触发或启动反推兜底。
     - 若卸载末仓时本就无活跃会话且无非忽略残留：直接清理空目录（Windows 偶发 `EBUSY`/`EPERM` 时自动降级置为 `pending_cleanup` 而不中断卸载）。

---

### 4.6 左侧可切换目录树外壳、全端入口与统一选仓交互

1. **导入、开关与删除全端闭环入口**：
   - **导入入口**：在 `AddProjectMenuOpenContent.tsx`（及 `launch-add-project-menu-action.ts`）增加「导入聚合根目录（多仓）」菜单项（本地或 `runtime:` 目录直达 `importAggregateRoot`，裸 `ssh:` fail-closed 提示），同时在 `ArbiterSidebarShell` 顶栏提供导入入口；普通单 Git 仓维持原生 `add-repo`。
   - **开关双向可达**：在设置页 `ExperimentalPane.tsx` 挂载 `<ArbiterSidebarSettingsToggle />` 以便关闭后随时重开；在 `ArbiterSidebarShell` 顶栏提供一键切回原生侧边栏操作。
   - **删除路由对接**：在 `delete-worktree-flow.ts` 接入薄接缝：点击物理多仓容器删除时先调用 `precheckRemoveContainer` 并打开 `<ArbiterUnmountGuardDialog mode="container" />` 展示逐仓阻断明细与残留文件，确认（或强制确认）后携带 `precheckDigest` 调用 `removePhysicalContainer`；命中默认虚拟空间直接提示不可删除；命中命名虚拟空间走轻量确认仅清元数据。
2. **可切换三级目录树外壳（`ArbiterSidebarShell`）**：
   - 在 `src/renderer/src/components/sidebar/index.tsx` 按 `featureFlags.sidebarEnabled` 切换：关闭时渲染原生 `<WorktreeListGate />`；开启时保留外层 `SidebarToolbar`、`SidebarResizeSeam`、`SidebarModalHost` 与 `<WorktreeListShortcutKeyboard>`，内部对聚合根渲染三级目录树「聚合根项目 -> 置顶默认虚拟空间 + 自建虚拟空间 + `.worktrees` 物理工作区（可展开已挂载子仓列表与 `+`/`-` 热插拔按钮）-> 终端与 Agent 活动」，隐藏 70+ 未挂载静态源仓噪声。
   - 容器声明 `data-worktree-sidebar`、`role="listbox"`、`tabIndex={0}`，通过 `useWorktreeViewportKeyboardNavigation` 注册行列表直接复用 `<WorktreeCard>`、`WorktreeCardStatusLane`、`StatusIndicator`、`WorktreeCardAgents`、`WorktreeContextMenu`（对 `isDefault` 虚拟空间隐藏重命名与删除）与全局快捷键。
3. **统一选仓与预检确认弹窗**：
   - `ArbiterRepoPickerDialog`（新建与热插拔复用）：按 `domainGroup` 折叠分组、关键词实时过滤、单仓基准微调、调用 `previewBranchNames` 实时预览分支名，并在遇到前置锁占分支冲突时支持就地修改冲突仓分支名重试。
   - `ArbiterUnmountGuardDialog`（支持 `subrepo` 与 `container` 双模式）：逐仓列出 `dirtyFiles`、`untrackedFiles`、`unpushedCommits`（无 upstream 时标注所选 `unpushedBasisRef`，基准全部缺失时展示 `base_ref_missing` 阻断说明）与 `leftoverFiles`，遇到 `precheck_stale` 自动刷新摘要并提示最新变更明细二次确认。
   - 全部使用 `src/renderer/src/components/ui/` 原语与 `main.css` 语义 Token。

---

### 4.7 缓存与消息队列契约

- **外部 MQ**：无。
- **进程内缓存与双通道事件推送契约**：
  - Sidecar 通过 `AtomicSnapshotWriter` 维护单宿主写入队列与原子文件替换，每次变更统一调用公开方法 `runtime.notifyArbiterWorkspacesChanged({ repoId, worktreeId })`：
    - **本机宿主（`local`）**：`ProcessRuntimeNotifier` 在既有 `runtime.onClientEvent` 监听中拦截 `arbiterWorkspacesChanged`，通过 `targets.sendToAllFull('arbiterWorkspaces:changed', payload)` 推向各桌面窗口，经 `window.api.arbiterWorkspaces.onChanged(cb): () => void` 触发渲染层增量重读；窗口全关闭时由 `clearProcessRuntimeNotifier` 调用 `detachClientEvents()` 自动退订。
    - **远端宿主（`runtime:<envId>`）**：通过上游既有 `runtime.clientEvents.subscribe` 流推送 `RuntimeClientEvent`（`isRuntimeClientEvent` 白名单放行 `arbiterWorkspacesChanged`），在 `runtime-client-window-events.ts` 统一转为带有 `executionHostId` 的窗口事件（并在流 `ready` 重连帧自动补偿一次快照重读），连接生命周期与重连/退订完全复用 `registerRuntimeClientIpcBridge` 的 `createRuntimeClientEventsSync`，渲染端仅通过 `subscribeArbiterWorkspacesChanged(listener): () => void` 订阅，严禁自建平行 WebSocket 通道；Teammate 事件决策表对其配置 `'drop'` 避免泄漏。
  - 静态源仓扫描结果缓存于 Sidecar `discoveredRepos`，仅导入或显式点击重扫时刷新；
  - 子仓增删在工作区互斥锁内同步清理 `allowed-roots-cache` 并更新 `registered-worktree-roots-cache`，保障文件读写、Editor 全量 Diff 与 `TaskFolderUnifiedSourceControl` 零重启立即可用。

---

## 5. 边界条件与风险降级

1. **特殊路径与跨平台安全边界**：
   - `$HOME` 根目录及 macOS 受保护目录禁止触发递归扫描；扫描遇循环符号链接或无读权限目录单目录跳过。
   - 物理容器名拦截路径穿越、`..`、多段路径、`-` 开头、空格/点结尾与 Windows 保留设备名，并执行大小写无关碰撞检查与 `realpath` containment 校验。
   - Windows 长路径与盘符大小写差异统一通过 `path.resolve` + 剥离 `\\?\` 前缀 + `normalizeRuntimePathForComparison` 比对；Windows 无开发者模式权限时目录链接采用 `junction` 降级。
2. **0 仓容器、活跃 CWD 与分支保护边界**：
   - 受管 0 仓物理容器在反推中永久保留；末仓卸载存在活跃 PTY/Agent 会话或外部占用句柄时转为 `pending_cleanup` 延迟清理，保证不断开终端且规避 deleted CWD。
   - 分支回收严格要求 `branchCreatedByOrca === true` + 当前检出 + 非受保护分支，复用分支与存量反推分支默认保留；`gitdir`/`inode` 核验失败立即保留目录防止误删。
3. **非 Git 降级与远端宿主边界**：
   - 选中非 Git 聚合根虚拟空间时，`useOriginalFolderProject` 返回 `null`，右侧 `SourceControlPanel` 与 `ChecksPanel` 自动渲染原生非 Git 空态，不执行百仓扫描；`file-watches` 与 `lazy-folder-repo-git-upgrade` 均静默跳过。
   - `runtime:<envId>` 宿主机通过 Runtime RPC 在远端自治执行全套能力；无 `orcad` 的裸 `ssh:<connId>` 宿主机严格 fail-closed 拦截并引导切换宿主机。
4. **回滚与上游变基策略**：
   - 用户可在设置页或侧边栏关闭 `featureFlags.sidebarEnabled` 一键退回上游原生侧边栏；
   - Git 提交策略上将 `src/shared/arbiter/`、`src/main/arbiter/`、`src/preload/api/arbiter/`、`src/renderer/src/arbiter/` 独立模块提交与上游薄接缝提交严格拆分，确保每次 `git rebase upstream/main` 仅需核对受控接缝点。
