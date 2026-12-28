# 二元工作空间模型与终端环境规范

## Purpose

定义 `arbiter-orca` 聚合根项目的二元工作空间模型（默认/命名虚拟空间与 `<root>/.worktrees/<name>/` 物理多仓容器）、路径安全校验与并发串行保护、10 层存量容器自动反推纳管规则，以及跨端终端环境变量注入与嵌套剥离机制。

## ADDED Requirements

### Requirement: 聚合根虚拟工作空间生命周期管理

每个聚合根项目必须自动维护一个置顶、不可删除且不可改名的默认虚拟空间，并支持按需创建命名虚拟空间；所有虚拟空间均直接复用根项目物理路径作为工作目录，不创建任何 `git worktree`，删除命名虚拟空间仅移除记录。

#### Scenario: 默认虚拟空间自动补齐与保护

- **WHEN** 导入聚合根项目或刷新其工作区列表
- **THEN** 系统自动补齐并置顶名称为 `默认` 的虚拟空间（`isMainWorktree: true`）
- **AND** 界面、右键删除流与主进程接口均拒绝重命名或删除该默认虚拟空间

#### Scenario: 创建与安全删除命名虚拟空间

- **WHEN** 用户在聚合根下新建或删除自建命名虚拟空间
- **THEN** 新建虚拟空间直接共享根项目物理路径且不调用 `git worktree add`
- **AND** 删除该命名虚拟空间仅清理会话归属与工作区元数据，绝不删除磁盘目录或任何 Git 分支

### Requirement: 物理多仓容器创建、路径校验与分支模板编排

系统必须支持在 `<root>/.worktrees/<name>/` 下创建受管物理多仓容器（含 0 仓容器），执行容器名单路径段校验、大小写碰撞防护与 `realpath` Containment 校验；建树前预检分支锁占冲突，按模板解析分支并直接复用已有本地或远端分支。

#### Scenario: 路径安全校验与前置分支锁占预检

- **WHEN** 用户提交包含 `..`、路径分隔符、Windows 保留设备名、大小写碰撞名称创建容器，或任一子仓目标分支已被源仓其他 worktree 检出锁占
- **THEN** 系统在修改任何磁盘文件前整批拒绝并返回明确校验错误或冲突分支明细，允许用户修改后重试

#### Scenario: 勾选多仓创建物理容器并区分新建与复用分支来源

- **WHEN** 用户勾选多个子仓及 `branch_pr` 模式下的 SpecHub 创建物理容器，部分子仓目标分支在本地或远端已存在、部分为全新分支
- **THEN** 系统按模板解析 `{slug}`、`{change_id}`、`{repo}`（空 `change_id` 折叠分隔符并剥离首尾符号）及单仓基准分支建树
- **AND** 已有分支直接复用检出并标记 `branchCreatedByOrca: false`，新创建分支标记 `branchCreatedByOrca: true`，不因已有分支触发回滚

#### Scenario: 支持创建受管零子仓物理容器并跨重启保留

- **WHEN** 用户未勾选任何业务子仓仅输入合规名称创建物理容器
- **THEN** 系统创建受管 0 仓容器目录与 `emptyCleanupState: 'active'` 标记，重启或刷新反推时保留该容器并支持后续热挂子仓

### Requirement: 存量工作区容器自动反推纳管

聚合根加载或手动刷新时必须对 `<root>/.worktrees/*` 执行最大 10 层递归反推，通过子仓 `.git` 指针与常见 Git 目录补齐受管元数据及身份指纹，同时仅清理未纳管孤儿空壳或已无活跃会话的待清理空容器。

#### Scenario: 10 层深度反推历史多仓容器并保留受管身份边界

- **WHEN** `<root>/.worktrees/<name>/` 下存在平铺或深层业务域目录（最高 10 层）的历史多仓容器
- **THEN** 系统反推源仓库、当前分支及 `gitdir`/`inode` 身份指纹，标记 `identityOrigin: 'recovered'` 与 `branchCreatedByOrca: false`
- **AND** 与既有 `WorktreeMeta` 及 Sidecar 合并保留会话、显示名与 SpecHub 标记

#### Scenario: 区分受管零仓容器与孤儿空壳清理

- **WHEN** `<root>/.worktrees/<name>/` 内无任何有效 Git 子仓且仅含可忽略文件
- **THEN** 对属于未纳管孤儿空壳或处于 `pending_cleanup` 且已无活跃会话的目录执行清理；对处于 `active` 的受管零仓容器予以保留

### Requirement: 关闭隐式全量软链与跨端终端环境注入

创建聚合根物理多仓容器时必须默认关闭父目录非 Git 目录与普通文件的隐式全量软链接，改为在本地 PTY、Daemon PTY、远端运行时与 WSL 终端统一注入根目录与挂载仓环境变量，并将该组变量纳入嵌套剥离清单。

#### Scenario: 新建物理容器不生成父目录隐式软链接

- **WHEN** 聚合根目录包含非 Git 文档目录或散落配置文件，用户在其下新建物理多仓容器
- **THEN** 容器创建流程跳过 `linkLooseFiles`，容器目录内不生成其余未选仓库或父目录散落文件的软链接

#### Scenario: 跨端终端环境变量注入、WSL 透传与嵌套剥离

- **WHEN** 用户在虚拟空间或物理容器内启动桌面本地 PTY、Daemon PTY、远端 `orcad` 终端或 WSL 终端，或从终端内嵌套拉起子进程
- **THEN** 物理容器终端注入 `ARBITER_ROOT_PROJECT_DIR`、`ARBITER_WORKSPACE_KIND`、`ARBITER_WORKSPACE_NAME`、`ARBITER_WORKTREE_REPOS` 与 `ARBITER_SPEC_ROOT`（按需）
- **AND** WSL 路径经 `WSLENV` 逐项映射为 WSL 路径，且宿主启动与 6 处嵌套剥离清单在启动子进程前清除残留 `ARBITER_*` 变量
