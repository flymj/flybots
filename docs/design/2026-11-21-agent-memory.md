# Flybots 里的 Agent 记忆：就是内置 VoxLoom 的记忆

日期：2026-11-21
范围：flybots。完整的四仓记录在 VoxLoom 仓库的 `docs/superpowers/specs/2026-11-21-agent-memory-unification-design.md`，本文只写与 Flybots 有关的部分。

## 1. Flybots 没有、也不应该有自己的记忆

Flybots 只通过 `@voxloom/agent-client` 调用内置的 VoxLoom（见 `docs/design/2026-11-14-flybots-design.md`）。Flybots 里的 Agent 就是 VoxLoom 的 Agent，记忆按（账号 × Agent）存在 VoxLoom 受治理的存储里：敏感条目、遗忘纪元、所有者确认、保留期都在那一侧。应用再存一份，会出现两份互相不知道的记忆和两套遗忘规则。所以本轮没有改 Flybots 的产品代码，只补了内置 VoxLoom 在 Flybots 运行方式下的缺口。

## 2. 内置 VoxLoom 现在给 Flybots 用户什么

- **V1 每个面都有 Agent 侧记忆操作。** Agent API 运行（Flybots 的聊天、quick ask，即应用拒绝页面请求 management 的运行）里，Agent 自己有 `memory_search`、`memory_get`、`memory_note`：能检索自己的（账号 × Agent）库与同账号的 person 层，读全文，记一条“自动学到、未确认”的观察，所有者可在记忆页确认或忘记。以前这些操作只在带 management 标记的运行（主窗口）里有。
- **V2 sidecar 运行期间有记忆维护。** `voxloom up`（Flybots 的运行方式）现在运行个人库的夜间 Dream 与每小时清理，以前只有 `serve` 做。桌面应用白天才打开时，当天的 Dream 也会补做一次；介意每日一次的模型调用成本时，可把 Agent 的 dreamTime 设为关闭。
- **V3 入站 A2A 隔离。** 别人的 Agent 通过 A2A 调用你分享出去的 Agent 时，这次运行不再被注入、也不再学习你的个人记忆，也没有上述记忆操作。以前会（所有者的个人记忆，含敏感条目，会进入回答给对端的运行）。此前由对端对话学进库里的条目不会被自动清除，可在记忆页检查来源后忘记。
- **V4 运行启动的可靠性。** 事件流在运行写下第一条事件之前被打开时不再报 `events_expired`（`00c2851d`、`d414af4c`）；添加模型后立刻发起的第一次运行，在 executor 正被替换的窗口内不再被拒绝启动，而是最多等 20 秒（VoxLoom `28713dc4`、`f0f0b006`；见 §5）。

## 3. “源码完成”与“安装版生效”的差别

记忆行为在 VoxLoom 的二进制里，不在 Flybots 的源码里。VoxLoom 源码里的改动已经完成，不等于用户装的应用已经有了：

1. 用 Bun 1.4.2 在 VoxLoom 检出里重新编译内置二进制（VoxLoom 的生成包新鲜度检查在 1.4.2 下通过，1.3.14 下全部报过期）：`BUNDLE_COMPILE_COMMAND`，即 `VOXLOOM_FEATURES=a2a,group-memory-basic,outcome-memory,personal-memory bun run compile`（定义在 `scripts/lib/package-lib.ts`）。
2. 在 Flybots 重新打包（`bun run package:linux` / `package:macos`），打包脚本会核对二进制的特性集。
3. 重新安装。已安装的应用不会自动获得新行为，直到装上新包；sidecar 以安装包内的二进制为准。

内置 SDK（`vendor/voxloom-agent-client/`）本轮没有变化，不需要同步；用 `bun test tests/vendor.test.ts` 验证与同级 VoxLoom 一致。

## 4. 验证记录

测试都在临时目录里进行，没有接触任何运行中的应用或真实记忆库。

| 命令（Bun 1.3.14） | 结果 |
| --- | --- |
| `FLYBOTS_VOXLOOM_WORKING_TREE=1 bun test tests/integration-memory.test.ts` | 在 VoxLoom `f0f0b006` 上连续 6 次，每次 1 通过、0 失败、54 个断言 |
| 同一测试不带环境变量 | 跳过，退出码 0（来自草稿记录，本次未重跑） |
| `bun run typecheck` | 三个 tsc 项目均无错误（来自草稿记录，本次未重跑） |
| `bun test tests/vendor.test.ts` | 4 通过（SDK 未变，无需重新同步） |
| `FLYBOTS_VOXLOOM_WORKING_TREE=1 bun test tests/integration-real-model-plumbing.test.ts`（既有测试，真实 `voxloom up`） | `f0f0b006` 上连续 10 次通过 10 次（修复前同一测试 12 次中通过 5 次） |

`integration-memory` 经 `createCore` 与主进程运行通道、真实 `voxloom up`（同级工作树）和脚本化模型：quick 面运行里没有任何 `voxloom_admin*` 工具、三个记忆工具都在，`memory_note` 返回 `noted`；重启 sidecar；同一 Agent 的新对话里这条事实已被注入系统提示（标为未确认观察），`memory_search` 也返回它；另一个 Agent 检索为空；假密钥只出现在 Authorization 头与 `provisions.json`。

## 5. 添加模型后第一次运行的竞态

`integration-real-model-plumbing` 在“添加模型后立刻发起首次运行”这一步间歇失败：`voxloom up` 每 2 秒检查模型配置摘要，变化后在空闲时替换 executor 子进程，落在窗口内的首次运行原来被拒绝启动（`personal_executor_unavailable`，状态停在 `unavailable`）。VoxLoom `28713dc4` 让这样的运行在共享本地 executor 重新连接时最多等 20 秒再开始，轨迹里写明“在等执行服务”与“执行服务已连接”；等不到则与以前一样拒绝。`f0f0b006` 处理同一窗口的另一半：准入时 executor 在线、派发时会话刚好被替换，派发被拒绝一次后同样等待并重派一次。只有第一部分修复时，`integration-memory` 也会间歇失败（7 次中 3 次，原因就是这一半）。还有一种只在第一部分修复上见到的失败（28 次中 2 次，executor 接收运行后因不知道新添加的模型而失败，且长时间没有被替换），原因没有查清，在 `f0f0b006` 的 10 次里没有再出现，但不能据此认为已排除。数字与取证见 VoxLoom 仓库文档 §7.5。

## 6. 没有验证的部分

- 没有真实模型参与：“模型调用了记忆工具”的证据都来自脚本化端点，不能说明真实模型会不会主动查、主动记。
- 没有安装版验证：Flybots 没有重新打包，没有跑 `smoke:package`，没有安装或替换任何正在运行的应用。
- 个人模式的夜间 Dream 只在测试里用桩模型跑过；编译产物只验证了能启动。
- 来源为 `agent`、`digital_twin` 的运行“不能记”只有状态行与守卫的单元测试，没有端到端运行。
