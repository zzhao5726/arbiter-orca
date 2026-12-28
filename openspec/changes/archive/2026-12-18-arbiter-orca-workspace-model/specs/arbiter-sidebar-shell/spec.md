# 左侧目录树外壳与统一选仓交互规范

## Purpose

定义 `arbiter-orca` 聚合根导入与开关双向可达入口、可切换的左侧三级目录树外壳与上游工作区卡片/快捷键能力复用规范、百仓级按业务域分组的统一选仓与预检确认交互，以及非 Git 虚拟空间下右侧面板与 PR/Checks 的边界表现。

## ADDED Requirements

### Requirement: 可切换左侧三级目录树外壳、全端入口与上游能力复用

系统必须在项目导入菜单与设置页提供可见入口，支持在定制左侧三级目录树与上游原生侧边栏间双向无缝切换；开启时展示聚合根三级目录树并隐藏静态源仓噪声，同时直接复用上游工作区卡片、状态徽标、Agent 活动行、右键菜单与键盘快捷键。

#### Scenario: 导入聚合根入口与设置页开关双向切换

- **WHEN** 用户从项目添加菜单选择导入聚合根目录，或在设置页实验开关与侧边栏顶栏切换定制目录树开关
- **THEN** 本地或 `runtime:` 宿主机直达聚合根导入流程（裸 `ssh:` 提示不支持），关闭开关后仍可从设置页随时重新开启定制目录树

#### Scenario: 开启开关展示三级目录树并复用上游卡片与快捷键

- **WHEN** `featureFlags.sidebarEnabled` 为开启状态
- **THEN** 左侧栏展示「聚合根项目 -> 置顶默认虚拟空间 + 自建虚拟空间 + `.worktrees` 物理工作区（可展开已挂载子仓与热插拔入口）-> 终端与 Agent 活动」三级结构并隐藏数十个静态源仓噪声
- **AND** 直接渲染上游 `<WorktreeCard>` 与注册 `useWorktreeViewportKeyboardNavigation` 复用状态徽标、右键菜单与全局快捷键，对默认虚拟空间屏蔽删除与重命名入口

### Requirement: 按业务域分组的统一选仓与预检确认交互

新建物理多仓容器与运行中调整已挂载子仓必须复用同一套选仓交互界面，支持按业务域折叠分组、关键词实时检索、单仓基准微调、冲突分支就地修正与目标分支预览，并在卸载或删除时展示逐仓安全预检确认弹窗。

#### Scenario: 百仓规模下按业务域折叠分组、检索与冲突分支调整

- **WHEN** 用户在含约 79 仓的聚合根下打开新建物理容器或热插拔选仓弹窗，或遇到前置分支锁占冲突
- **THEN** 候选仓库按 `domainGroup` 折叠分组展示并支持按仓库名、相对路径或业务域实时过滤，通过 `previewBranchNames` 实时预览分支名
- **AND** 遇到目标分支冲突时可直接定位冲突子仓微调分支名或基准分支后重试

#### Scenario: 安全卸载与整容器删除弹窗逐仓明细交互

- **WHEN** 用户在左侧子仓卸载按钮或工作区右键删除菜单触发物理容器移除
- **THEN** 界面弹出 `ArbiterUnmountGuardDialog` 展示逐仓脏文件、未跟踪文件、未推送提交（无 upstream 时标注所选比较基准，基准缺失时展示 `base_ref_missing` 阻断说明）与容器残留文件明细
- **AND** 遇到 `precheck_stale` 时自动刷新最新阻断明细并要求二次确认后方可执行强制清理

### Requirement: 非 Git 虚拟空间降级与物理容器 PR/Checks 聚合边界

选中非 Git 聚合根的虚拟空间时，系统不得触发对静态源仓池的批量 Git 状态扫描，且右侧版本控制、PR 与 Checks 面板必须平滑降级为空态；物理多仓容器通过内置多仓版本控制面板内的 PR 状态徽章聚合各成员 PR/Checks。

#### Scenario: 非 Git 虚拟空间不触发原目录探测并平滑降级右侧面板

- **WHEN** 用户选中非 Git 聚合根的默认或命名虚拟空间并打开右侧边栏
- **THEN** `useOriginalFolderProject` 对该聚合根返回 `null`，避免向数十个未挂载静态源仓发起 `getMultiRepoStatus` 批量探测
- **AND** 右侧 `SourceControlPanel` 与 `ChecksPanel` 渲染原生平滑降级空态提示，不抛出错误通知

#### Scenario: 物理多仓容器在统一多仓面板中聚合各成员 PR 与 Checks

- **WHEN** 活跃工作区为挂载了多个 Git 成员的物理容器
- **THEN** 右侧 `TaskFolderUnifiedSourceControl` 及其内置 `TaskFolderPrStatusBadge` 逐成员展示各仓库分支的推送、PR 与 Checks 状态，保持与上游单仓 `ChecksPanelBody` 的边界隔离
