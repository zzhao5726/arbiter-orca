# 聚合根项目与源仓发现规范

## Purpose

定义 `arbiter-orca` 对非 Git 多级聚合根目录与普通单 Git 仓的导入与宿主机分派边界、静态源仓 10 层深度递归发现与业务域分组规则、外挂 Sidecar 配置持久化边界，以及大规模源仓与非 Git 根目录下的低耗静默监听策略。

## Requirements

### Requirement: 聚合根目录导入、宿主机分发与静态源仓深度发现

系统应当支持在本地及 `runtime:` 远端宿主机导入非 Git 多级聚合根目录并保留普通单 Git 仓既有路径（裸 `ssh:` 宿主机按 fail-closed 拦截）；对聚合根执行 10 层递归扫描发现全部源仓并按相对路径保留业务域分组，跳过派生目录、构建产物、隐藏目录与符号链接。

#### Scenario: 多级聚合目录递归扫描与业务域分组

- **WHEN** 用户通过项目导入入口在 `local` 或 `runtime:` 宿主机导入包含一级独立仓及 `callcenter/`、`crm/`、`jianjoe/` 等二级与深层子仓的非 Git 聚合根目录
- **THEN** 系统在最大 10 层深度内递归扫描全部 `.git` 目录型源仓库（不设 100 仓截断上限）
- **AND** 按相对路径首级目录提取业务域分组标签（根目录直接子仓归入 `根目录`）并写入对应宿主的静态索引池

#### Scenario: 跳过派生 worktree 与忽略目录

- **WHEN** 聚合目录下存在 `.worktrees/`、`node_modules`、`target`、`dist`、`build`、`.` 开头隐藏目录、目录符号链接或 `.git` 为文件的派生 worktree
- **THEN** 扫描器跳过上述目录与符号链接且遇 `.git` 文件指针仅停止向下递归而不登记为源仓库

#### Scenario: 裸 SSH 宿主机拦截与受保护用户目录兼容

- **WHEN** 用户针对无 `orcad` 的裸 `ssh:` 宿主机执行聚合根导入或操作，或传入 `$HOME` 受保护目录，或导入普通单 Git 仓
- **THEN** 裸 `ssh:` 宿主机严格 fail-closed 拦截并提示切换本地或 Remote Runtime，`$HOME` 受保护目录拒绝扫描
- **AND** 普通单 Git 仓库按上游原生单仓路径开箱导入且不生成聚合根扩展配置

### Requirement: 外挂 Sidecar 项目扩展配置持久化

系统不得修改上游原生 SQLite 核心持久化 Schema，必须将聚合根项目的 SpecHub 绑定、分支命名模板、单仓基准分支覆盖、静态源仓池及界面开关等扩展元数据原子落盘至各宿主机 Profile 级独立 Sidecar 文件。

#### Scenario: 持久化 SpecHub 双模式配置

- **WHEN** 用户在项目设置中为聚合根绑定外部或内部 SpecHub 并选择 `branch_pr` 或 `main_direct` 模式
- **THEN** 扩展配置原子写入独立 Sidecar 文件 `orca-arbiter-workspaces.json`，不修改 `profile-state.db` 表结构

#### Scenario: 持久化分支模板与单仓基准分支覆盖

- **WHEN** 用户配置 SpecHub 与业务仓分支模板（含 `{slug}`、`{change_id}`、`{repo}`）、单仓模板覆盖或单仓基准分支覆盖
- **THEN** 系统按 `relPath` 优先、`repoName` 回退规则持久化并可在后续新建或热挂载中实时读取

### Requirement: 静态源仓与非 Git 聚合根静默低耗监听

系统必须将扫描发现的数十个源仓库仅保留在静态候选池中，不得批量注册为后台持续监听的独立仓库；同时必须禁止对非 Git 聚合根目录启动 Git 自动升级轮询或整根全量递归文件监听。

#### Scenario: 导入大规模源仓不启动全量后台监控

- **WHEN** 导入包含约 79 个源仓库的聚合根目录
- **THEN** 未挂载进活跃物理工作区的源仓库不注册 worktree 目录监听或 `.git` 常驻监听
- **AND** 静态源仓索引在导入、打开聚合项目的选仓对话框或用户显式刷新时重扫

#### Scenario: 抑制非 Git 聚合根升级探测与整根递归监听

- **WHEN** 聚合根为非 Git 目录且用户停留在其虚拟工作空间
- **THEN** `lazy-folder-repo-git-upgrade` 跳过该聚合根且文件监听入口抑制整根 `@parcel/watcher` 递归订阅
