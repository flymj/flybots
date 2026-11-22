---
status: design-approved
date: 2026-11-22
scope: voxloom + flybots
---

# Agent 生命周期与互写权限模型

## 背景与决定

审计发现旧模型把所有者账号门（`management:true` → ownerDoor）交给 Agent 会话：任何持管理工具的
Agent 可直读直改直删兄弟 Agent，无批准闸；同时 workspace/发布等 owner-only 写入在 Flybots 部署里
没有暴露面（sidecar 以 `VOXLOOM_NO_WEB_UI=1` 启动、无 Console cookie 会话），导致配置修不下去。

所有者决定（2026-11-22 会话）：

1. 权限面简化为「所有者交互运行」origin 判定，不再用 management 标记/owner 门区分 Agent 会话。
2. 任意本地 Agent 可互写兄弟配置（instructions/limits/model/workspace/发布/skill 挂载），直写、
   无逐次批准（OpenClaw/Hermes 式互助）。
3. 创建/销毁 Agent 例外：任何本地 Agent 可提案，所有者逐次批准才执行。
4. 跨 Agent 完整配置读保留（只读面）。
5. Flybots「Can manage VoxLoom」开关删除。
6. 记忆工具层 per-Agent 隔离不变；person 层同账号共享不变；无 sandbox 时 shell 仍以所有者系统
   权限运行——记忆隔离是工具层语义，不是文件系统硬隔离（所有者接受 fs 开放）。

## 权限面（VoxLoom）

origin 判定：`source.provider === "mcp"` 且 `principalAccountId === 运行账号` 且非 delegated
（`source.provider` 为 agent/a2a）且非 scheduled。满足者为「所有者交互运行」。

- 所有者交互运行获得账号管理面读+写：`list_agents`、`get_agent`、`list_agent_revisions`、
  `update_agent`（含兄弟与自身；字段含 workspaceDirectories、a2aPublished、limits、skills、
  mcpServers、instructions、model 等现有 agentCreateObjectSchema 字段）。直写，无 ack 键要求。
- `create_agent` / `delete_agent` 从该直写面移除。改由 `agent_self.propose_create_agent` /
  `agent_self.propose_delete_agent` 提案，confirm-tier，进入现有 personal_changes 审批链
  （kinds 新增 `agent_create` / `agent_delete`；10 分钟有效；apply 时 revision CAS；失败写
  failureCode 与 outcome；undo 记录沿用）。
- 创建提案自带默认包：limits = 2/2/1800/600/200（maxConcurrentTasks/maxChildAgentsPerTask/
  maxTaskRuntimeSeconds/maxChildRuntimeSeconds/maxToolCallsPerTask）。工作目录**不需要新默认根**：
  `kind:"home"` 的有效路径本就是 per-Agent 的 `agent-homes/<agentId>`（审计把投影里空的 path 字段
  误读为共享根）；worker 模式下 `path` 条目只允许账号 `projects/` 或 `agent-homes/` 子树
  （`assertAgentWorkspacePathAllowed`），故提案的可选 workspaceRoot 必须落在该子树内。
  提案可覆盖默认包；批准即整包生效。
- 销毁提案含 target ref 与 reason；批准执行现有 delete 清理（调度、授权、密钥、会话引用）。
- delegated / scheduled 运行维持现有限制：不能改配置（self_delegated_run / self_scheduled_run /
  admin_delegated_run / admin_scheduled_run 语义不变），也不能提生命周期提案。
- 移除 `assertNoSelfWorkspaceChange`：workspace 自改与互改合法（owner ack 或 owner-interactive 直写）。
  实施口径：owner-interactive 运行经 `ownerConfirmed` principal 直写（confirm-tier 不再提案）；
  console self-apply 的 SELF_APPLY_FIELDS 增 workspaceDirectories（仍需 ack 键）。
- owner-apply（Console/CLI）的 ack 键规则保留，仅服务 owner 面；Agent 互写不经过 owner-apply。
- 记忆：`#agentMemory` scope 仍为 {accountId, 运行 Agent}，参数不可选 store；person 层只读共享；
  delegated 运行禁 memory_note。不变。

## 批准流

- 提案写入 personal_changes（state=pending），Flybots Changes 卡片渲染新 kinds；所有者经现有
  approve API（management preset 凭据，ownerDoor）approve/reject。
- approve 的 expectedRevision 口径＝提案记录自身 revision（实测确认），非运行 revision。
- apply 失败（revision 冲突等）→ state=failed + failureCode + outcome「批准后执行失败，未做任何
  修改」；不静默、不部分写入。
- 过期（10 分钟）→ failed/expired 语义沿用现有链。

## Flybots 变更

- 删除「Can manage VoxLoom」开关：ConversationHeader 开关 UI、app-state managementOff、
  setManagement IPC channel/preload/handler、runs 传参 `management:true` 全部移除。
  settings 的 managementOff 键容忍保留（parse 保留未知键）但不再读取使用。
- Agent 运行凭据不变：endpoint token 仍为 management preset，供 approve API 与 qca-outbound 使用。
- Changes UI 复用：新增 kinds 的摘要文案（创建/销毁 + 默认包预览）。
- 协作授权（collabGrantAt）不受影响。

## 错误与测试

- 错误码复用 self_* / admin_*；新增提案操作拒绝码沿用 self_invalid_input / self_unavailable /
  admin_delegated_run / admin_scheduled_run。
- VoxLoom 单测：origin 四象限（交互/delegated/scheduled/外部 a2a）；互写直写生效（含 workspace、
  发布、limits）；lifecycle 提案 approve/reject/expiry/stale-revision；记忆 scope 回归；
  delegated/scheduled 拒绝回归。
- Flybots 单测：运行不再带 management；Changes 渲染 agent_create/agent_delete；开关移除后
  header/state 无残留引用。
- 活体验收（安装版）：flyclaw 直改 CFO limits 生效；flyclaw 提 create 与 delete 各一次 scratch
  Agent 经所有者批准；消息让 SLA大屎 自改 workspace 根生效；用互写直写补齐四个 Agent 的独立
  默认根与 SLA/CFO/swe05 发布（此前被 owner-only 面阻塞的两项）。

## 迁移与部署

- 旧 failed 的 workspace 提案保留历史不作废；**workspace 无需重做**（per-Agent home 已隔离）；
  部署后以互写直写补齐 SLA/CFO/swe05 的 a2aPublished=true（此前被 owner-only 面阻塞的唯一配置项）。
- 部署链：voxloom 改+测试+重编 bundle 二进制 → flybots 改+测试+重打包 → 安装重启 → 活体验收。
- 双远程提交沿用各仓 AGENTS.md（flybots 同 SHA 双推；voxloom master + origin-publish cherry-pick）。

## 不做

- 不启用 account sandbox（fs 硬隔离）——所有者接受 fs 开放；如日后要硬隔离另开任务。
- 不新建 host-capability provider、不新建权限存储；复用 personal_changes 与现有管理面。
- 不改记忆工具层语义。