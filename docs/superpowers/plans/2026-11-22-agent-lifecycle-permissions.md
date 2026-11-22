# Agent 生命周期提案与互写权限模型 Implementation Plan

> **Status: implemented.** voxloom bdb99fad→5a088ffd（origin/main 3bb3c63e 内容对齐），flybots c2f109f（双远程）。
> 实施偏差：T1 的 ownerInteractive 闸最终收回——management 标记改为服务端按凭据 preset 写入（51dd444a），
> 请求字段退役；T2 保留 D3（instructions 仍须所有者批准）；chat 门 create/delete 改为记录 lifecycle 提案并
> 回 awaiting（13848007）。活体验收脚本：`scripts/accept-permissions.ts`。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把 Agent 会话的权限面从 management/owner 门改为「所有者交互运行」origin 判定：跨 Agent 配置直写（OpenClaw 式互写），创建/销毁改为所有者逐次批准的提案，删除 Flybots 管理开关。

**Architecture:** VoxLoom 侧改 `adminRefusal` 的 origin 闸、admin-service 的 assistant 字段/确认规则（新增 `agent-owner` apply source）、self-capability 新增两个生命周期提案操作并复用 personal_changes 审批链；Flybots 侧删开关与 `management:true` 传参、Changes UI 增加新 kinds 文案。

**Tech Stack:** TypeScript + Bun（voxloom `bun test` / `bun run typecheck:server`；flybots `bun test tests` / `tsc -p tsconfig.*.json`），Electron 打包链 `bun scripts/package.ts macos`。

**Spec:** `docs/superpowers/specs/2026-11-22-agent-lifecycle-permissions-design.md`（flybots 仓，commit 7e31af8）。

**仓库约定:** flybots 双远程同 SHA 双推（`origin`=gitlab master、`cursor`=main）；voxloom 先 `alibaba HEAD:master` 再 `origin-publish` cherry-pick 推 `origin HEAD:main`。只 stage 任务文件；flybots 工作区原有脏 package.json 与学习类未跟踪文件不动。

---

### Task 1: VoxLoom origin 闸（adminRefusal）

**Files:**
- Modify: `../voxloom/src/accounts/personal-tools/admin-protocol.ts:41-57`
- Modify: `../voxloom/src/accounts/personal-tools/service.ts:3393-3394`
- Test: `../voxloom/tests/admin-origin.test.ts`（新建）

- [ ] **Step 1: 写失败测试**

```ts
import { expect, test } from "bun:test";
import { adminRefusal } from "../src/accounts/personal-tools/admin-protocol.ts";

const authority = { principal: { kind: "account", accountId: "acc-1" } } as never;
const base = { authority, delegated: false, sharedPlugins: false, rehearsal: false, wired: true };

test("owner-interactive Agent API run gets the admin surface without the management marker", () => {
  expect(adminRefusal({ ...base, provider: "mcp", agentApiManagement: false, ownerInteractive: true })).toBeNull();
  expect(adminRefusal({ ...base, provider: "mcp", agentApiManagement: true, ownerInteractive: false })).toBeNull();
});

test("remote MCP, delegated and scheduled runs stay refused", () => {
  expect(adminRefusal({ ...base, provider: "mcp", agentApiManagement: false, ownerInteractive: false })).toBe("delegated_run");
  expect(adminRefusal({ ...base, provider: "agent", agentApiManagement: true, ownerInteractive: true })).toBe("delegated_run");
  expect(adminRefusal({ ...base, provider: "routine", agentApiManagement: true, ownerInteractive: true })).toBe("scheduled_run");
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd ../voxloom && bun test tests/admin-origin.test.ts`
Expected: FAIL（`ownerInteractive` 不在输入类型/判定中）。

- [ ] **Step 3: 改 adminRefusal**

`admin-protocol.ts` 输入加字段并改第 50 行：

```ts
export function adminRefusal(input: {
  provider: PersonalRequestSource["provider"];
  agentApiManagement: boolean;
  /** The run is the owner's own Agent API conversation (api: thread), even without the management marker. */
  ownerInteractive: boolean;
  authority: RunAuthority; delegated: boolean; sharedPlugins: boolean; rehearsal: boolean; wired: boolean;
}): AdminRefusal | null {
  if (input.provider === "routine") return "scheduled_run";
  if (input.provider === "agent" || input.provider === "a2a" || input.provider === "digital_twin") return "delegated_run";
  if (input.provider === "mcp" && !input.agentApiManagement && !input.ownerInteractive) return "delegated_run";
  if (input.delegated) return "delegated_run";
  const { principal } = input.authority;
  if (principal.kind !== "account" || requesterAccountId(input.authority) !== principal.accountId) return "not_account_owner";
  if (input.sharedPlugins) return "shared_group_run";
  if (input.rehearsal) return "rehearsal";
  if (!input.wired) return "unavailable";
  return null;
}
```

`service.ts:3394` 调用点补 `ownerInteractive`（用现有 `apiConversationOf`，见 agent-run.ts:309 的用法）：

```ts
    return adminRefusal({ provider: source.provider, agentApiManagement: source.agentApi?.management === true,
      ownerInteractive: apiConversationOf(source) !== null,
      authority: tracked.authority, delegated, sharedPlugins: tracked.sharedPlugins !== null, rehearsal: this.#rehearsal, wired: this.#admin !== null });
```

若 `apiConversationOf` 未在该文件 import，从 `./agent-run.ts`（或其导出源）补 import；grep 确认导出名。

- [ ] **Step 4: 跑测试确认通过 + 全量 sanity**

Run: `cd ../voxloom && bun test tests/admin-origin.test.ts && bun run sanity`
Expected: 新测试 PASS；sanity 0 fail。

- [ ] **Step 5: Commit**

```bash
cd ../voxloom && git add src/accounts/personal-tools/admin-protocol.ts src/accounts/personal-tools/service.ts tests/admin-origin.test.ts
git commit -m "Grant the admin surface to owner-interactive Agent API runs without the management marker"
```

---

### Task 2: 互写直写（agent-owner apply source，去 workspace 自改禁令与 widening 确认）

**Files:**
- Modify: `../voxloom/src/admin/admin-service.ts:297-305,1060-1070`（source union 与字段/确认规则）
- Modify: `../voxloom/src/accounts/personal-tools/admin-port.ts:114-140`（update_agent 传 source）
- Modify: `../voxloom/src/accounts/personal-tools/service.ts:5072`（confirm hook 对 owner-interactive 直写）
- Test: `../voxloom/tests/agent-mutual-write.test.ts`（新建）

- [ ] **Step 1: 写失败测试**

夹具照 `tests/account-resource-roots.test.ts` 模式（`AdminService` + `resolvePaths` + `mkdtempSync` 内存/临时 registry）：

```ts
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AdminService } from "../src/admin/admin-service.ts";
import { resolvePaths } from "../src/config/paths.ts";

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "voxloom-mutual-"));
  const paths = resolvePaths(root, {});
  const admin = new AdminService(paths); // 构造签名以 admin-service.ts 实际为准（参考 account-resource-roots.test.ts）
  return { admin, root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("agent-owner source writes sibling workspace/publish/limits directly", () => {
  const f = fixture();
  try {
    // 先经 admin 创建两个 Agent（owner source），再对兄弟以 agent-owner patch：
    const patch = { workspaceDirectories: [{ kind: "path", path: join(f.root, "ws-sibling"), access: "read_write", isDefault: true }], a2aPublished: true, limits: { maxConcurrentTasks: 2 } };
    const res = f.admin.updateAgent({ agentId: siblingId, expectedRevision: 1, patch, source: "agent-owner", actor: "flyclaw" });
    expect(res.agent.revision).toBe(2);
  } finally { f.cleanup(); }
});

test("self source still refuses workspace; assistant widening still confirms", () => {
  const f = fixture();
  try {
    expect(() => f.admin.updateAgent({ agentId: ownId, expectedRevision: 1, patch: { workspaceDirectories: [] }, source: "self" })).toThrow(/workspaceDirectories/);
    expect(() => f.admin.updateAgent({ agentId: ownId, expectedRevision: 1, patch: { modelId: "bailian:x" }, source: "assistant" })).toThrow(/confirmation/);
  } finally { f.cleanup(); }
});
```

（`siblingId/ownId` 由夹具内 owner-source create 返回；若 `updateAgent` 签名含额外必填项，按 admin-service.ts:1060 区域补齐。）

- [ ] **Step 2: 跑测试确认失败**

Run: `cd ../voxloom && bun test tests/agent-mutual-write.test.ts`
Expected: FAIL（source union 无 "agent-owner"）。

- [ ] **Step 3: 改 admin-service**

`updateAgent` 输入 `source: "assistant" | "restore" | "self" | "agent-owner"`；规则：

```ts
    if (input.source === "self") assertNoSelfWorkspaceChange(input.patch);
    const disallowed = Object.keys(input.patch).filter(key => !(ASSISTANT_FIELDS as readonly string[]).includes(key));
    // agent-owner = the owner's own interactive Agent run: full field set, direct write (owner decision 2026-11-22).
    if (input.source !== "agent-owner" && disallowed.length > 0) throw new AdminAssistantFieldError(disallowed);
```

widening 确认（抛 `AdminConfirmationRequiredError` 处）加同源豁免：`input.source !== "agent-owner"` 才抛。`ASSISTANT_FIELDS` 若不含 workspaceDirectories/a2aPublished/limits，为 agent-owner 单独用全字段集（`agentCreateObjectSchema` keys）而非扩 ASSISTANT_FIELDS（不影响 assistant）。

- [ ] **Step 4: admin-port 与 confirm hook**

`admin-port.ts` update_agent 分支：principal.channel === "chat" 且 run 为 owner-interactive 时以 `source: "agent-owner"` 调 updateAgent（owner-interactive 标记由 service  wiring 传入，复用 Task 1 的 `ownerInteractive`）；其余保持 "assistant"。
`service.ts:5072` confirm hook：owner-interactive 时传 `undefined`（直写，不提案）；其余保持 `#proposeSelfChange`。

- [ ] **Step 5: 跑测试 + sanity，Commit**

Run: `cd ../voxloom && bun test tests/agent-mutual-write.test.ts && bun run sanity`
Expected: PASS / 0 fail。

```bash
cd ../voxloom && git add src/admin/admin-service.ts src/accounts/personal-tools/admin-port.ts src/accounts/personal-tools/service.ts tests/agent-mutual-write.test.ts
git commit -m "Allow owner-interactive agent runs to write sibling config directly"
```

---

### Task 3: 生命周期提案（create/delete → personal_changes 审批链）

**Files:**
- Modify: `../voxloom/src/accounts/personal-tools/self-approvals.ts:38`（kinds union）与 summary 函数（238-240 区域）
- Modify: `../voxloom/src/accounts/personal-tools/self-protocol.ts:19`（SelfOperation）+ schemas + SELF_ERROR_CODES 增 `admin_lifecycle_proposal_required`
- Modify: `../voxloom/src/executor/self-capability.ts:92`（grants operations）+ operations 表 + invoke result schema 分支
- Modify: `../voxloom/src/accounts/personal-tools/service.ts`（self invoke 处理 + `#runApproved` 7292 起按 kind 分派 create/delete）
- Modify: `../voxloom/src/accounts/personal-tools/admin-port.ts:117`（delete_agent/create_agent 对 agent-owner 拒绝直写）
- Test: `../voxloom/tests/agent-lifecycle-proposal.test.ts`（新建）

- [ ] **Step 1: 写失败测试**

服务级夹具照 `tests/agent-api.test.ts`（起 personal service + Agent API HTTP，management token 发 run）；单元级直接断言 kinds/summary：

```ts
import { expect, test } from "bun:test";
// 单元：self-approvals summary 对新 kind 的文案
// expect(summaryOf({ kind: "agent_create", ... })).toContain("创建 Agent");
// 服务级（agent-api.test.ts 夹具）：
// 1) owner-interactive run 调 agent_self.propose_create_agent {name:"scratch"} → pending，record.kind==="agent_create"，items 含默认 limits 2/2/1800/600/200 与默认根；
// 2) approve（expectedRevision=提案 revision）→ applied，agents 列表出现 scratch；
// 3) reject → rejected，列表无 scratch；
// 4) 等过期（夹具时钟快进 10min）→ expired；
// 5) approve 前并发改目标 revision → failed + failureCode；
// 6) propose_delete_agent {ref, reason} approve → 删除且其 schedules 清理；
// 7) delegated run（agent_call 子任务）调 propose_* → admin_delegated_run；scheduled → admin_scheduled_run；
// 8) agent-owner 直调 create_agent/delete_agent → admin_lifecycle_proposal_required。
```

- [ ] **Step 2: 跑测试确认失败**

Run: `cd ../voxloom && bun test tests/agent-lifecycle-proposal.test.ts`
Expected: FAIL（操作不存在）。

- [ ] **Step 3: 协议与审批 kinds**

`self-approvals.ts:38`：`export type SelfApprovalKind = "agent_config" | "agent_skills" | "control_tool" | "agent_create" | "agent_delete";`
summary 函数增分支：`agent_create` → `创建 Agent：<name>`；`agent_delete` → `销毁 Agent：<ref>（reason）`。
`self-protocol.ts`：SelfOperation 增 `"propose_create_agent" | "propose_delete_agent"`；args schemas：

```ts
export const proposeCreateAgentArgsSchema = z.object({
  name: z.string().min(1).max(80), instructions: z.string().max(64_000).optional(),
  serviceProfile: z.record(z.string(), z.unknown()).optional(), modelId: z.string().max(200).optional(),
  limits: z.object({ maxConcurrentTasks: z.number().int().min(1).max(8), maxChildAgentsPerTask: z.number().int().min(0).max(8),
    maxTaskRuntimeSeconds: z.number().int().min(60).max(7200), maxChildRuntimeSeconds: z.number().int().min(60).max(7200),
    maxToolCallsPerTask: z.number().int().min(10).max(2000) }).partial().optional(),
  workspaceRoot: z.string().max(400).optional(),
}).strict();
export const proposeDeleteAgentArgsSchema = z.object({ ref: z.string().min(3).max(200), reason: z.string().min(1).max(2000) }).strict();
```

result schema：`z.object({ approvalId: z.string(), code: z.string(), state: z.literal("pending"), expiresAt: z.number() }).strict()`。
SELF_ERROR_CODES 增 `"admin_lifecycle_proposal_required"`；`self-capability.ts` messages 增对应中文句（「创建/销毁 Agent 必须提案并经所有者批准，不能直写」）。

- [ ] **Step 4: self-capability grants 与 operations 表**

grants operations 数组（line 92）追加 `"propose_create_agent", "propose_delete_agent"`；operations 表加两个 entry（description 写明默认包与批准闸）；invoke 的 result schema 分支加两个操作 → 上述 result schema。

- [ ] **Step 5: service invoke 与 apply 分派**

self invoke handler（`#agentMemory` 同层的 switch）加两操作：校验 owner-interactive（Task 1 闸）否则 `admin_delegated_run`/`admin_scheduled_run`；构造 change `{kind:"agent_create"|"agent_delete", expectedRevision: 目标当前 revision（create 用 0/账号 revision 口径以 #proposeSelfChange 现有签名为准）, patch: 默认包+覆盖, items: 预览项}` 调 `#proposeSelfChange`；返回 pending 回执。
`#runApproved`（7292）在 control 分支外按 `apply.kind` 增分支：agent_create → 以 owner principal 调 admin create（默认包整包）；agent_delete → 调 admin delete（现有清理）；失败写 failureCode。
`admin-port.ts` create/delete 分支：source agent-owner → throw 新码（直写拒绝）。

- [ ] **Step 6: 跑测试 + sanity，Commit**

Run: `cd ../voxloom && bun test tests/agent-lifecycle-proposal.test.ts && bun run sanity`
Expected: PASS / 0 fail。

```bash
cd ../voxloom && git add src/accounts/personal-tools/self-approvals.ts src/accounts/personal-tools/self-protocol.ts src/executor/self-capability.ts src/accounts/personal-tools/service.ts src/accounts/personal-tools/admin-port.ts tests/agent-lifecycle-proposal.test.ts
git commit -m "Route agent create/delete through owner-approved lifecycle proposals"
```

---

### Task 4: Flybots 删管理开关与 management 传参

**Files:**
- Modify: `src/renderer/components/ConversationHeader.tsx:104`（开关 UI 移除）
- Modify: `src/renderer/app.tsx:418,449-453,458,520`（manage/toggleManagement/managementHeader 移除）
- Modify: `src/renderer/state/app-state.ts:35,46,194`（managementOff 状态移除）
- Modify: `src/shared/ipc.ts:1009` + CHANNELS managementSet/managementSwitches + parsers + surfaces
- Modify: `src/preload/preload.ts:68`
- Modify: `src/main/ipc-handlers.ts:413-420`
- Test: `tests/shell.test.ts`、`tests/ipc.test.ts`（channel surface 断言随删随改）+ 新增 `tests/management-removed.test.ts`

- [ ] **Step 1: 写失败测试**

`tests/management-removed.test.ts`：渲染 header 不含 "Can manage VoxLoom"；`CHANNELS` 无 managementSet/managementSwitches；app-state initial 无 managementOff；startMessage  payload 不含 management（用现有 fakes 断言 runs.start 输入）。

- [ ] **Step 2: 跑测试确认失败**

Run: `bun test tests/management-removed.test.ts`
Expected: FAIL。

- [ ] **Step 3: 删开关链路**

按 Files 列表逐处删除：header 开关块与 management prop；app.tsx `manage`/`toggleManagement`/`managementHeader` 调用与 `management:` 传参（send 里 `{ management: manage }` 整段移除）；app-state managementOff 字段与 action；ipc channel/parser/surface/API 类型；preload；handlers 两个 handler。settings parse 的 managementOff 保留（容忍旧键）但 main 不再读。同步修 shell/ipc 测试的 channel 清单断言。

- [ ] **Step 4: 跑测试 + typecheck，Commit**

Run: `bun test tests && ./node_modules/.bin/tsc --noEmit -p tsconfig.node.json && ./node_modules/.bin/tsc --noEmit -p tsconfig.renderer.json && ./node_modules/.bin/tsc --noEmit -p tsconfig.e2e.json`
Expected: 除既有 packaging.test（工作区脏 package.json 所致）外 0 fail；typecheck OK。

```bash
git add src/renderer/components/ConversationHeader.tsx src/renderer/app.tsx src/renderer/state/app-state.ts src/shared/ipc.ts src/preload/preload.ts src/main/ipc-handlers.ts tests/management-removed.test.ts tests/shell.test.ts tests/ipc.test.ts
git commit -m "Remove the Can-manage-VoxLoom toggle; agent runs no longer carry the owner door"
```

---

### Task 5: Flybots Changes 视图放行新 kinds

**Files:**
- Modify: `src/main/project.ts:149`（kind 过滤放行 agent_create/agent_delete）
- Modify: `src/shared/model.ts:255`（ChangeView union 增两 kind）
- Test: `tests/changes-kinds.test.ts`（新建）

- [ ] **Step 1: 写失败测试**

```ts
import { expect, test } from "bun:test";
import { toChangeView } from "../src/main/project.ts"; // 导出名以 project.ts 实际为准（149 行所在函数）
test("lifecycle kinds pass the change view filter", () => {
  const raw = { kind: "agent_create", items: [], expiresAt: 1, summary: "创建 Agent：scratch" };
  expect(toChangeView(raw)).toMatchObject({ kind: "agent_create" });
  expect(toChangeView({ ...raw, kind: "agent_delete" })).toMatchObject({ kind: "agent_delete" });
});
```

- [ ] **Step 2: 跑测试确认失败**

Run: `bun test tests/changes-kinds.test.ts`
Expected: FAIL（kind 被过滤丢弃）。

- [ ] **Step 3: 放行 kinds**

`project.ts:149` 条件增 `|| raw.kind === "agent_create" || raw.kind === "agent_delete"`；`model.ts:255` union 的 kind 列表增两值。渲染层直接显示服务端 summary（无 kind 专属标签，grep 确认），无需改组件。

- [ ] **Step 4: 跑测试 + typecheck，Commit**

Run: `bun test tests/changes-kinds.test.ts && ./node_modules/.bin/tsc --noEmit -p tsconfig.node.json && ./node_modules/.bin/tsc --noEmit -p tsconfig.renderer.json`
Expected: PASS / OK。

```bash
git add src/main/project.ts src/shared/model.ts tests/changes-kinds.test.ts
git commit -m "Pass lifecycle proposal kinds through the Changes view"
```

---

### Task 6: 部署与活体验收 + 补齐阻塞配置

**Files:** 无源码改动；产物 `release/mac-arm64/Flybots.app`。

- [ ] **Step 1: voxloom 重编 bundle**

Run: `cd ../voxloom && VOXLOOM_FEATURES=a2a,group-memory-basic,outcome-memory,personal-memory bun run compile`
Expected: `dist/voxloom-a2a+group-memory-basic+outcome-memory+personal-memory` 更新。

- [ ] **Step 2: flybots 打包安装重启**

Run: `bun scripts/package.ts macos`；`osascript -e 'tell application "Flybots" to quit'`；旧 app 移 `~/.Trash/Flybots-pre-lifecycle-<HHMM>.app`；`ditto release/mac-arm64/Flybots.app /Applications/Flybots.app`；`open -a Flybots`。
Expected: endpoint.json 恢复、sidecar 新 pid。

- [ ] **Step 3: 活体验收（Agent API，management preset token）**

a) flyclaw 直改 CFO limits（update_agent cross-agent）→ registry revision +1 且 limits 生效，无审批弹窗；
b) flyclaw `propose_create_agent` scratch → Changes 卡片出现 → approve API（expectedRevision=提案 revision）→ 新 Agent 存在且带默认包；再 `propose_delete_agent` → approve → 删除且调度清理；
c) 消息让 SLA大屎 自改 workspace 根（update_config 或 update_agent self）→ 生效；
d) 互写直写补齐：SLA/CFO/swe05 a2aPublished=true（workspace 无需改动：kind home 已 per-Agent 隔离于 agent-homes/<id>；审计误读已纠正）；
e) delegated 运行（agent_call 子任务）尝试 update_agent → 拒绝码回归。

- [ ] **Step 4: 双远程提交**

flybots：`git push origin HEAD:master && git push cursor HEAD:main`。
voxloom：`git push alibaba HEAD:master`；`git checkout origin-publish && git cherry-pick origin-publish..master && git push origin HEAD:main && git checkout master`。

- [ ] **Step 5: 回执汇总**（逐条列 a-e 的 revision/schedule_id/approvalId 与 DB 核验结果）。