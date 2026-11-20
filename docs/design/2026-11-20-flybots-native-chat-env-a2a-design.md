# Flybots 原生化演进设计：零内置网页、Chat-First 配置、宿主环境共享与 A2A 对称导入导出

日期：2026-11-20
状态：已实现（S1–S4，2026-11-21）
范围：双仓协同 —— `flybots`（桌面前端与 Electron 主进程）+ `voxloom`（个人模式 `voxloom up`、Agent API v1、Control Catalog 与 CLI）

---

## 1. 背景与现状诊断：为什么当前感觉“做到了一半、不彻底”

VoxLoom 最初是面向**多租户平台**设计的（内置 Operator Console / Personal Workbench 网页、按账号隔离的 `personal-auth/<uid>/<plugin>/generation-N` 凭证目录、严格裁剪的 executor 环境变量、服务端 SSRF 私有网段拦截）。

Flybots 是建立在 VoxLoom 之上的**单用户个人桌面应用**。随着 F1–F10 及近期迭代不断增量补丁，当前出现了四个明显的结构性割裂：

1. **内置 VoxLoom 网页的“逃生门”依然无处不在**
   - `openConsole`（[ipc-handlers.ts](file:///Users/flymj/workspace/code-base/fly-family/flybots/src/main/ipc-handlers.ts#L247-L279)）与 `personal-login-link` 分布在 **7 个 UI 入口**：`StatusLine`、`WelcomeCard`、`SettingsPage`、`ModelsPage`、`McpPage`、`SkillsPage`、`ApprovalCard`，且多处报错文案仍引导用户去“VoxLoom Console”。
   - [provider-admin.ts](file:///Users/flymj/workspace/code-base/fly-family/flybots/src/main/provider-admin.ts#L18-L34) 甚至绕过 Agent API 直接读取磁盘上的 `console-token` 去调 `/api/admin/v1/provisions`，导致远端 SSH 节点上的模型 Provider 根本无法管理。

2. **配置体验被撕裂在“半成品 GUI 表单 + 半成品 Chat 工具 + Console 兜底”之间**
   - 导航菜单（`⋯`）已膨胀为 7 项：`Chat / Changes / Models / MCP / Skills / Bots / Settings`。
   - `McpPage` 本身就是一个典型半成品（[McpPage.tsx](file:///Users/flymj/workspace/code-base/fly-family/flybots/src/renderer/components/McpPage.tsx#L117-L177)）：既列不出已配置的 MCP 列表，也不支持本地 `stdio` MCP 和 OAuth MCP，反而写着“请去 Console 或 CLI 配置”。
   - 与此同时，对话侧（`voxloom_admin` + Change 卡片 + 安全输入窗）虽然已经跑通了框架，但能力未收口：缺少 `stdio` MCP、缺少 OAuth 授权闭环、缺少 Routines/Teams/Integrations 等管理能力，且部分审批仍落入 `consoleOnly`。

3. **宿主环境被多租户隔离机制强行截断（`dws` / `a1` / `gh` 无法直接沿用本机环境）**
   经代码排查，当前存在 **四层阻断**，导致用户本机已安装、已登录的 `dws`、`a1`、`gh` 等工具无法直接继续使用：
   - **层 1（GUI 启动缺 Login Shell 环境）**：[main.ts](file:///Users/flymj/workspace/code-base/fly-family/flybots/src/main/main.ts#L46-L57) 从 Dock/Finder/桌面启动时，`process.env` 仅有极简系统 `PATH`，代码只硬编码补了 `~/.local/bin`、`/opt/homebrew/bin`、`/usr/local/bin` 三个目录，丢失了 nvm/pyenv/go/cargo/代理/自定义 CLI 路径与环境变量。
   - **层 2（`local-executor.ts` 几乎清空了子进程环境）**：[local-executor.ts](file:///Users/flymj/workspace/code-base/fly-family/voxloom/src/personal/local-executor.ts#L64-L71) 的 `executorEnvironment()` 仅白名单放行 `PATH`、`HOME`、`VOXLOOM_EXECUTOR_MODE` 和 4 个 `VOXLOOM_*` 变量，剥离了 `HTTP_PROXY`、`HTTPS_PROXY`、`NO_PROXY`、`SSH_AUTH_SOCK`、`GH_CONFIG_DIR`、`XDG_CONFIG_HOME`、`KUBECONFIG`、`USER`、`SHELL`、`LANG` 等一切用户环境。
   - **层 3（`native-cli-bin` PATH Shim 强行劫持 `dws` / `a1` / `gh`）**：即使在 `VOXLOOM_EXECUTOR_MODE=local` 个人模式下，[native-cli-process.ts](file:///Users/flymj/workspace/code-base/fly-family/voxloom/src/executor/native-cli-process.ts#L156-L162) 仍把 `executorRoot/native-cli-bin` 塞到 `PATH` 最前面，拦截 `dws`、`a1`、`gh`，经 `native-cli.sock` 转发给父进程的 `PluginCommandHost` —— 后者强制要求用户在 `<dataDir>/personal-auth/<uid>/<plugin>/generation-N/` 下重新 OAuth / 扫码登录；若未绑定则直接报 `plugin_command_refused`（甚至未进入 fallback 原因列表）。
   - **层 4（即使 Fallback 也会剥离凭证环境与常用参数）**：[native-cli-contract.ts](file:///Users/flymj/workspace/code-base/fly-family/voxloom/src/executor/native-cli-contract.ts#L83-L94) 在 fallback 时剥离 `GH_*`、`GITHUB_*`、`DWS_*`、`A1_*`、`ALIYUN_*`、`AWS_*`、`*_TOKEN` 等全部环境变量，并禁止 `--profile`、`--config`、`-y`、`--yes`。

4. **A2A 导出与导入极度不对称，且导入后的 Agent 是“二等公民”**
   - **导出端**：在侧边栏 Agent 菜单（[AgentActions.tsx](file:///Users/flymj/workspace/code-base/fly-family/flybots/src/renderer/components/AgentActions.tsx#L17-L18)）有 `Share over A2A…`，但它只能把裸 JSON 写进剪贴板，不支持导出文件、不支持查看或吊销已分享的连接。
   - **导入端**：侧边栏底部的 `Import Agent…` 只认 `.vxagent`；真正的 A2A 导入按钮 `Paste Flybots connection` 藏在 `Bots` 页一个默认折叠的 `<details>Connect a bot that runs somewhere else (advanced)</details>` 里（[BotsView.tsx](file:///Users/flymj/workspace/code-base/fly-family/flybots/src/renderer/components/BotsView.tsx#L135-L144)），且没有导入前能力预览、不支持文件导入、不支持自由粘贴或标准 A2A Card 导入。
   - **架构割裂**：导入后只作为 Flybots 进程内孤立的 `A2aBot` 存在，**既没有持久化会话历史，也完全不可见于本地 VoxLoom** —— 你的本地 Agent 无法通过 `agent_call` 调用它！而 VoxLoom 自身虽有 `kind: "a2a"` Agent 类型，却在 [console-server.ts](file:///Users/flymj/workspace/code-base/fly-family/voxloom/src/admin/console-server.ts#L1363) 明确禁止人直接与它对话，且 [net-policy.ts](file:///Users/flymj/workspace/code-base/fly-family/voxloom/src/accounts/personal-tools/net-policy.ts#L82) 拒绝局域网私有 IP、也不支持 `pin` 证书固定校验。

---

## 2. 总体架构与核心原则

核心定位：**Flybots 是用户本机上完整、自洽的个人 Agent 桌面应用；VoxLoom 是它背后的无头本地/远端执行引擎（Sidecar + CLI + Agent API）。**

```mermaid
flowchart TB
  subgraph UI["Flybots Frontend（唯一 UI，零内置网页）"]
    Chat["Chat + Changes 收件箱\n（所有日常操作、Skills、MCP、Routines、知识库、记忆、团队、A2A 对话）"]
    Models["Models 设置页\n（Provider / 默认模型 / 本地发现）"]
    Network["Network 设置页\n（代理 Proxy / 远端 SSH 节点 / A2A 发布与吊销）"]
    Settings["App Settings\n（快捷键 / IME / 自启 / 数据目录 / 宿主环境诊断）"]
    SecureWin["Secure-Input Window\n（唯一密钥采集窗口）"]
  end

  subgraph Main["Electron Main Process（受控桥接层）"]
    IPC["Typed IPC\n(src/shared/ipc.ts)"]
    SDK["@voxloom/agent-client\n(Agent API v1)"]
    CLI["VoxLoom CLI Runner\n(SidecarManager.cliCommand)"]
    EnvCap["Login Shell 环境捕获\n+ Proxy 合并"]
    OAuthCb["Loopback OAuth 回调接收器\n(仅外部服务商 OAuth)"]
  end

  subgraph Engine["VoxLoom Engine (voxloom up --no-web-ui --host-env)"]
    API["Agent API v1 + Control Plane\n(Changes / Secure Fields / Search+Invoke)"]
    LocalAgent["Local Agents\n(kind: local)"]
    RemoteA2A["Imported A2A Agents\n(kind: a2a，由远端 Provider 执行)"]
    Exec["Local Executor (Host-Inherit)\n直接复用用户 PATH / HOME / dws / a1 / gh / stdio MCP"]
  end

  UI <--> IPC
  IPC --> SDK --> API
  IPC --> CLI --> Engine
  EnvCap --> Engine
  OAuthCb --> API
  API --> LocalAgent --> Exec
  API --> RemoteA2A -->|"HTTPS + Pin / Bearer\n(人直聊 & agent_call 共用)"| Provider["远端 Provider 方 A2A 服务"]
```

### 四条架构铁律

1. **零内置网页跳转（Flybots-Only Frontend）**：
   - 彻底移除 `openConsole`、`personal-login-link` 和所有指向 VoxLoom Operator/Personal Web UI 的入口与文案。
   - Flybots 启动 sidecar 时传入 `--no-web-ui`，VoxLoom 仅作为 API/执行引擎运行。
   - Flybots 只通过 **Agent API v1（`@voxloom/agent-client`）** 与 **`voxloom` CLI** 与引擎交互；不再读取 `console-token` 绕路调内部 Admin HTTP 端点。
2. **极简 GUI 边界，其余全部 Chat-First**：
   - 仅 **Models**、**Network**、**App Settings** 保留独立设置界面（冷启动/基础设施/桌面 shell 能力）。
   - **Skills、MCP、Agent 调优、Routines、Knowledge、Memory、Teams、Integrations、A2A 连接管理** 全部彻底收敛到 **Chat + Change 卡片 + 安全输入窗**。
3. **宿主环境原生共享（Personal App = User's Own Environment）**：
   - 在个人模式（`voxloom up` 默认）下，不再套用多租户 `personal-auth/` 隔离与 `dws/a1/gh` shim 劫持；直接继承用户本机的 shell 环境、工具与登录态。
   - 多租户服务端（`voxloom serve` / `dedicated_executors`）保持原有隔离机制完全不变。
4. **A2A 导出与导入完全对称，导入即一等公民**：
   - A2A 导入的 Agent 注册为本地 VoxLoom 内的 `kind: "a2a"` Agent，其模型、工具、技能与推理全部由远端 Provider 提供；在本地既可直接聊天（含持久化历史），也可被本地 Agent 通过 `agent_call` 协作调用。

---

## 3. 设计模块一：彻底移除内置 VoxLoom 网页 & 精简前端导航

### 3.1 信息架构收敛（从 7 页收敛到 4 + 1）

| 视图 | 定位 | 包含内容 | 相比现状变化 |
|---|---|---|---|
| **Chat**（主视图） | 主工作区 + Chat 配置中心 | 左侧 Agent 列表（本地 + 远端 A2A）+ 统一导入入口；对话区 + Steps + Change/Approval 卡片；顶部 Agent 信息轻抽屉（只读展示当前挂载的 Skills / MCP / 工作区，提供“在对话中调整”快捷提示） | 新增统一导入入口与只读能力摘要 |
| **Changes**（收件箱） | 待确认/历史变更中心 | 所有待确认、待填密钥（打开安全窗）、可撤销（Undo）的 Change | 保持并增强，承接所有聊天配置与 MCP/Skill 审批 |
| **Models** | 模型与 Provider 设置 | Provider 增/删/改/测试/刷新、本地模型扫描（Ollama / LM Studio）、T-One 一键接入、默认模型切换 | 去掉“Open Console”；迁移到 Agent API，**同步支持远端 SSH 节点** |
| **Network** | 网络、代理、远端节点与 A2A 发布 | ① HTTP/HTTPS Proxy 与 `NO_PROXY`；② 远端计算节点（SSH Servers，原 `BotsView` 中的 `Run bots on another machine`）；③ 本机 A2A 发布开关、监听网卡/端口、已签发 A2A 邀请列表与一键吊销 | **新增**；取代原零散的 `BotsView` |
| **Settings** | Flybots 应用自身设置 | Quick-Ask 全局快捷键、内置输入法（Aerie IME）、开机自启、VoxLoom 二进制与数据目录、宿主环境继承状态（只读显示探测到的 `dws`/`a1`/`gh` 等工具及路径） | 去掉“Open Operator Console”；增加宿主环境诊断卡片 |

**移除的页面与入口：**
- **移除 `SkillsPage.tsx`**、**移除 `McpPage.tsx`**、**移除原 `BotsView.tsx`**（其三项内容分别归位：Create Bot 已在侧边栏 `+`；SSH Servers 归入 `Network`；A2A 导入归入侧边栏对称导入入口与对话）。
- **彻底删除 `CHANNELS.openConsole`、`window.flybots.openConsole`、`consoleAvailable`、`personal-login-link` 调用**，并清理 `StatusLine`、`WelcomeCard`、`ApprovalCard`、`SettingsPage`、所有错误文案中对 VoxLoom Console / Personal Page 的引用。

### 3.2 VoxLoom 侧配套改动

1. **`voxloom up --no-web-ui`**：
   - `startAdminConsole` 增加 `serveWebUi?: boolean`（默认 `true` 以兼容终端直接用 `voxloom console`；`voxloom up` 支持 `--no-web-ui`，Flybots 启动本地及 SSH 远端 sidecar 时固定传入）。
   - 关闭静态资源（`/`、`/assets/console.*`、`/workbench`）和 `personal-login-link` 路由，仅保留 `/api/agent/v1/*`、`/api/mcp/v1` 及可选 A2A TLS ingress。
2. **Provider 管理进入标准 Agent API v1（淘汰 `console-token` 读取）**：
   - 在 `AGENT_API_ROUTES` 新增（仅 operator + management preset）：
     - `GET /api/agent/v1/providers` → 返回脱敏后的 Provider 列表与 `revision`（不含任何 API Key）。
     - `POST /api/agent/v1/providers/:providerId/discover` → 使用服务端存储的 Key 探测远端模型列表。
   - Control Catalog 新增两个 operator Change 工具（可经 `POST /api/agent/v1/changes` 或对话 `search`/`invoke` 调用）：
     - `update_model_provider`（可选 secret field `apiKey`，不填则保留原密钥）
     - `remove_model_provider`（confirm 级，删除前展示影响模型）
   - 同步更新 `@voxloom/agent-client` SDK 并用 `bun scripts/sync-agent-client.ts` 更新 vendored 副本。
   - **收益**：彻底删除 `flybots/src/main/provider-admin.ts` 里读取 `console-token` 的旁路逻辑，且 **远端 SSH 服务器上的 VoxLoom 也能在 `Models` 页中完整增删改测 Provider**。
3. **消灭 `ApprovalCard` 的 `consoleOnly` 死角**：
   - 在个人模式（`voxloom up`）下，确保所有 MCP 写操作审批、Host 审批、工作区写审批都带有 `hostApprovals` 能力并在 Flybots 的 `ApprovalCard` / `ChangeCard` 内可直接 Approve / Reject；若连接旧版本 VoxLoom 不支持，明确提示升级 VoxLoom CLI/安装包，不再给“Open the Console”按钮。

---

## 4. 设计模块二：宿主环境原生共享（`dws` / `a1` / `gh` 等零配置直接沿用）

### 4.1 设计原则：区分“个人桌面应用”与“多租户服务端”

| 维度 | 多租户服务端（`voxloom serve` / `dedicated_executors`） | 个人桌面模式（`voxloom up` 默认，Flybots 本地 & SSH 个人节点） |
|---|---|---|
| OS 用户模型 | 服务端共享账号 / 独立低权 executor 用户 | **就是当前登录用户自己** |
| CLI 执行路径 | `native-cli-bin` shim → `PluginCommandHost` → `personal-auth/` 隔离凭证目录 | **直接执行用户本机 PATH 上的真实 CLI**，复用用户 `$HOME`、Keychain、配置文件 |
| 环境变量 | 极简白名单 | **继承用户 Login Shell 环境（黑名单剥离内部密钥）** + Network 代理覆盖 |
| 账号认证 | 必须在 VoxLoom 内走 `connect_account` 重新绑定 | **免重复配置**；本机已登录即直接可用，未登录按原生工具方式登录一次即可（系统与 Flybots 共享） |
| 适用工具 | 仅限打包声明的 `dws`/`a1`/`gh`/`gerrit`/`glab` | **所有用户本机 CLI**：`dws`、`a1`、`gh`、`glab`、`gerrit`、`git`、`kubectl`、`docker`、`bl`、`bun`、`python` 等全部天然可用 |

### 4.2 四层端到端打通方案

#### 第一层：Flybots 启动期捕获用户真实 Login Shell 环境

新建 `flybots/src/main/host-env.ts`（纯 Node，无 Electron 依赖，可单测）：

- **问题**：macOS 从 `.app`（Dock / Finder / Spotlight / 开机自启）或 Linux 从 `.desktop` 启动时，`process.env` 丢失用户在 `~/.zshrc` / `~/.bashrc` / `~/.profile` 里配置的 `PATH` 与环境变量（例如 Homebrew、nvm、fnm、conda、go/bin、cargo/bin、公司内网 CLI 安装目录、`GH_CONFIG_DIR`、代理等）。
- **方案**：
  1. 启动 sidecar 前，在 macOS/Linux 上执行一次受限探针：
     `execFile(userShell, ["-lic", "env -0"], { timeout: 3000, maxBuffer: 256 * 1024 })`（使用 `null`-delimited 输出避免多行值解析歧义，若当前已从交互终端启动且 `FLYBOTS_SKIP_SHELL_ENV=1` 则跳过；超时或失败安全降级为 `process.env` + 常见路径补齐）。
  2. 合并优先级（从低到高）：
     `loginShellEnv` → `process.env`（启动时显式传入的变量优先，便于开发调试）→ **Flybots `Network` 页配置的 Proxy**（若用户选“手动代理”则覆盖 `HTTP_PROXY`/`HTTPS_PROXY`/`NO_PROXY` 及小写形式；若选“直连”则清除；默认“跟随系统/环境”）。
  3. 明确剔除 Electron 自身内部变量（`ELECTRON_*`、`CHROME_*`）以及 Flybots 自身内部变量（除显式允许的 `FLYBOTS_*` 外）。
  4. **远端 SSH 节点同步打通（[remote.ts](file:///Users/flymj/workspace/code-base/fly-family/flybots/src/main/remote.ts)）**：
     - 远端通过非交互 `ssh host exec ~/.flybots/.../voxloom up` 启动时同样常缺 `~/.profile` / `~/.bashrc` 中的 `PATH`。
     - 不在远程 shell 字符串里拼接用户输入（保持 `AGENTS.md` 远端命令安全不变量），而是让 **VoxLoom 自身在 `--host-env` 启动时** 也能按需补全当前用户的 login shell `PATH`/环境（见下层），这样本地和远端 SSH 服务器行为完全一致，且不改动 `remoteCommand` 的严格白名单！

#### 第二层：VoxLoom `voxloom up --host-env`（个人模式默认开启）

在 `voxloom/src/personal/up.ts` 与 `voxloom/src/personal/local-executor.ts` 中引入 **Host-Inherit 运行模式**：

- **CLI 标志**：`voxloom up` 新增 `--host-env`（**个人模式默认开启**）与 `--isolated-cli`（显式回退到多租户隔离插件模式，用于测试或高隔离需求）。
- **自补全登录环境（兼顾本地 GUI 与远端 SSH）**：若进程未携带 `VOXLOOM_SHELL_ENV_RESOLVED=1` 且为 `--host-env`，`voxloom up` 自身执行一次轻量 login shell `PATH` 探测（有 2s 超时保护，不阻塞启动），补齐远端 SSH 非登录会话缺失的 `PATH`。
- **`executorEnvironment()` 改造（[local-executor.ts](file:///Users/flymj/workspace/code-base/fly-family/voxloom/src/personal/local-executor.ts#L64-L71)）**：
  - 在 `hostEnv: true` 模式下，改为 **完整继承父进程用户环境 + 安全黑名单过滤**：
    - **保留**：`PATH`、`HOME`、`USER`、`LOGNAME`、`SHELL`、`TMPDIR`、`LANG`、`LC_*`、`TERM`、`TZ`、`XDG_*`、`SSH_AUTH_SOCK`、`GPG_TTY`、`HTTP_PROXY`、`HTTPS_PROXY`、`ALL_PROXY`、`NO_PROXY`（含小写）、`GH_*`、`GITHUB_*`、`DWS_*`、`A1_*`、`ACODE_*`、`KUBECONFIG`、`DOCKER_*`、`NODE_*`、`GOPATH`、`CARGO_HOME` 等全部用户环境。
    - **严格剥离（黑名单）**：
      - `VOXLOOM_CONSOLE_TOKEN`、`VOXLOOM_MCP_TOKEN`、`VOXLOOM_LOCAL_KEY`、`VOXLOOM_EXECUTOR_SECRET`、`VOXLOOM_PERSONAL_A2A_*`
      - 任何仅属 VoxLoom 平台凭证存储或内部控制的 `VOXLOOM_*` 内部变量
      - 动态链接注入保护变量（如不信任来源的 `LD_PRELOAD`、`DYLD_INSERT_LIBRARIES` 若非必要可按策略控制；正常保留用户工具所需环境）
  - 显式传入 `VOXLOOM_HOST_ENV=1` 给 `agent-executor`。

#### 第三层：在 `VOXLOOM_HOST_ENV=1` 下关闭 `native-cli-bin` 劫持

修改 [executor-main.ts](file:///Users/flymj/workspace/code-base/fly-family/voxloom/src/executor/executor-main.ts#L640) 与 [native-cli-process.ts](file:///Users/flymj/workspace/code-base/fly-family/voxloom/src/executor/native-cli-process.ts)：

1. 当 `VOXLOOM_EXECUTOR_MODE === "local" && VOXLOOM_HOST_ENV === "1"` 时：
   - **不再调用 `setupExecutorNativeCli()` 向 `PATH` 前置 `dws/a1/gh` forwarder shim！**
   - **不再用 `materializePluginCliBin` 覆盖宿主上已有的同名 CLI**（除非该插件本身是无本机二进制的纯插件扩展）。
   - Agent 的 shell 工具（`run_command`）运行 `dws`、`a1`、`gh` 时，100% 如同用户在自己终端敲下命令一样：
     - 命中用户本机真实的 `/opt/homebrew/bin/gh`、`~/.local/bin/dws`、`a1` 等二进制；
     - 直接读取用户自己的 `~/.config/gh/hosts.yml`、macOS Keychain、`~/.dws`、`~/.a1`、`~/.gitconfig`、`~/.ssh`；
     - 不再出现 `plugin_command_refused`、`native_cli_arg_forbidden`、`native_cli_fell_through`！

#### 第四层：保留“内置工具技能文档 + 自动宿主探测”，去掉冗余 `connect_account` 引导

为什么不能只删 shim 就完事？因为 VoxLoom 内置的 `plugins/{dws,a1,github,gerrit,gitlab}/skills/usage/SKILL.md` 里包含大量**宝贵的 CLI 用法知识**（例如 `dws` 子命令参数规范、`a1` 常用工作流、`gh` 最佳实践），以前只有在 `personal-auth/` 绑定了账号后才会注入给模型！

改造方案：
1. **宿主工具探测（`host-tools-probe.ts`）**：
   - `voxloom up`（host-env 模式）启动时及按需探测本机 `PATH` 上是否存在已知工具（`dws`、`a1`、`gh`、`glab`、`gerrit` 等），记录 `{ id, binary, version?, found: true }`（纯只读检查，绝不执行登录或写操作，绝不触碰或读取凭证文件内容）。
   - 通过 `GET /api/agent/v1/meta`（或新增只读字段 `hostEnvironment: { mode: "host" | "isolated", detectedTools: [...] }`）暴露给 Flybots 的 `Settings` 页用于状态展示与排障。
2. **自动注入 Usage Skills（无需重复绑定）**：
   - 对于在宿主 `PATH` 上已探测到的内置工具（如 `dws`、`a1`、`gh`），自动将其对应的 usage `SKILL.md` 投影为只读可用技能上下文，并在 `self-context.ts` 中附加明确的宿主环境说明：
     > *"本机运行于用户个人宿主环境（host-env）：`dws`、`a1`、`gh` 等本机 CLI 直接复用用户自身环境与登录态，可在 shell 中直接调用，无需通过 `connect_account` 重新绑定。若命令提示未登录或会话过期，直接告知用户对应的原生登录命令即可。"*
   - 在 `host-env` 模式下，从 `voxloom_admin` 中隐藏或将 `connect_account` 标记为“仅多租户模式适用，个人模式直接使用本机 CLI 登录态”，避免模型误导用户去走多租户扫码绑定。
3. **写操作工作区与安全边界**：
   - 个人桌面模式下，默认开放 Agent 对自身工作区以及用户明确授权目录的读写（同时清晰显示沙箱状态）；
   - 高危/外部副作用仍可通过 Agent 指令或运行时策略把关，**且 Flybots/VoxLoom 自身密钥（LLM API Key、A2A Key、本地访问令牌）物理隔离在主进程与父进程，永远不会暴露在 executor shell 环境变量中**。

---

## 5. 设计模块三：Chat-First 配置彻底收口（覆盖 Skill / MCP / Routine / Team / Integration）

当前设计文档 [2026-11-14-flybots-user-onboarding-design.md](file:///Users/flymj/workspace/code-base/fly-family/flybots/docs/design/2026-11-14-flybots-user-onboarding-design.md) 已经确立了 **Change（D2）+ Undoable-or-Confirmed（D3）+ Secure-Input Fields（D4）+ Search-then-Invoke（D6）** 四大机制。要把“做到一半”变成“彻底可用”，只需沿着这套成熟机制把缺失的最后一块拼图补齐：

### 5.1 MCP 全类型对话配置（重点补齐 `stdio` 与 `OAuth`）

现状：只支持无认证或 Bearer Token 的 `streamable-http` MCP，**不支持个人桌面最常用的本地 `stdio` MCP，也不支持对话内 OAuth 授权**。

| MCP 场景 | 补齐方案 | 确认与安全机制 |
|---|---|---|
| **本地 `stdio` MCP（新增）** | VoxLoom `src/mcp/servers.ts` 扩展 `transport: "stdio"`：`{ command, args, cwd?, env?, secretEnvNames? }`（仅 `host-env` 个人模式可用，多租户模式拒绝）。Catalog 新增 `add_stdio_mcp_server`（通过 `search`/`invoke` 触达）。 | **Confirm 级 Change**：卡片明确展示完整 `command + args`、工作目录、非敏感环境变量与权限级别；若声明了 `secretEnvNames`（如 `GITHUB_PERSONAL_ACCESS_TOKEN`、`BRAVE_API_KEY`），通过动态 `fields` 弹 Flybots **安全输入窗**采集，值直接加密存入 VoxLoom CredentialStore，永不入对话。 |
| **HTTP + 自定义 Secret Headers（补齐）** | 新增 `add_mcp_server_with_headers`（或统一由 `add_mcp_server` 接受 `secretHeaderNames: string[]` 动态生成 `fields`）。 | 同上，安全输入窗采集每个 header 值。 |
| **HTTP + OAuth（补齐，无需 Console）** | 新增 `add_oauth_mcp_server`（confirm 级，配置 URL/scopes/clientId）与 `start_mcp_oauth`（启动一次本地 loopback 回调监听 `http://127.0.0.1:<ephemeral>/oauth/callback`，返回 `authorizationUrl`）。Flybots 在收到 OAuth 类型的待办卡片时提供“在浏览器中授权”按钮（调用 `openExternal` 打开**第三方 OAuth 服务商页面**，非 VoxLoom 页面），授权回调自动命中 loopback 完成换票并刷新卡片状态！ | 授权码和 Token 全程不经渲染进程、不入聊天记录；仅允许经 OAuth Discovery 校验的 HTTPS 授权地址。 |
| **更新 / 工具级策略 / 挂载** | 新增 `update_mcp_server`（修改 `readOnly`、`allow`/`deny`/`confirm` 工具模式、`timeoutMs`）。优化工具返回引导：添加 MCP 成功后返回 `next` 引导模型顺手询问或提议挂载到当前 Agent（`update_agent` `mcpServers`）。 | 放宽写权限或新增挂载仍为 Confirm 级 Change；收紧权限支持 Direct + Undo。 |

**典型用户对话体验：**
> 用户：“帮我配一个 Playwright 的本地 MCP，挂到当前助手上”
> Agent：调用 `voxloom_admin.search({ area: "mcp" })` → 提议 `add_stdio_mcp_server`（`command: "npx", args: ["-y", "@playwright/mcp@latest"]`）→ Flybots 弹出结构化 Change 卡片，用户点 **Approve** → Agent 紧接着提议 `update_agent({ mcpServers: [..., "playwright"] })` → 用户点 **Approve** → Agent 调用 `test_mcp_server` 验证连通并汇报可用工具。**全程零表单、零终端、零跳网页！**

### 5.2 Skills 对话全闭环

现状已有 `host_skills.*`、`list_library_skills`、`install_library_skill`（Git/archive/SKILL.md/`fromAgent`）、`remove_library_skill`、`attach_agent_skills`、Dream 草稿。补齐最后 4 处体验断点：

1. **新增 `detach_agent_skills`**：从指定 Agent 上移除一个或多个已挂 Skill（支持 Undo 恢复 revision），避免模型为了删一个 skill 需要重传完整 digest 列表。
2. **新增 `inspect_library_skill`**：只读查看某个库内 Skill 的名称、描述、权限等级、关联文件清单与正文摘要，方便用户问“我装了哪些 skill，xx skill 是干嘛的”。
3. **本地目录/文件安装体验（尊重 `AGENTS.md` 文件安全不变量）**：
   - 在 `host-env` 个人模式下，`install_library_skill` 允许接收宿主已存在的本地路径（`localPath`，经 canonical 校验且**强制 Confirm 级 Change**，卡片展示扫描出的 skill 名、权限级别与完整路径，由用户在桌面明确确认后导入）；
   - 同时保留 `host_skills.install` 在当前 Agent 工作目录内即时写技能、测技能，再通过 `install_library_skill({ fromAgent })` 一键提升到全局技能库。
4. **清理残留文案**：把 `promote_skill_candidate` 等工具 description 里的“enable it afterwards in the skill settings”改为“随后可调用 `attach_agent_skills` 挂载到目标 Agent”。

### 5.3 其余配置全面收口（彻底完成 V5 Parity）

全部挂在 `search` / `invoke` 之后（不增加模型常驻 tool 数量），覆盖用户可能用对话提出的所有日常配置需求：

| 领域 | 现状 | 本次补齐的 Catalog 工具（均带 D3 规则） |
|---|---|---|
| **Agent 高级项** | `CHANGE_UPDATE_AGENT_KEYS` 限制了一部分字段；无版本回滚工具 | 放开 `workspaceDirectories`、`limits`、`continuousTask`、`a2aPublished`（均 confirm 级）；新增 `list_agent_revisions`、`restore_agent_revision`（confirm 级） |
| **定时任务（Routines）** | CLI 已有完整 `voxloom routine`，但对话里只有 `control_loop` | 新增 `list_routines`、`create_routine`、`update_routine`、`set_routine_enabled`、`run_routine_now`、`delete_routine`（其中 `workspaceWrite: true` 和 `delete` 为 confirm 级） |
| **协作团队（Teams）** | `list_teams` 仅限 MCP，对话不可见 | 开放 `list_teams` 到 chat；新增 `create_team`、`update_team`、`delete_team`、`check_team` |
| **搜索与外部集成（Integrations）** | 仅 CLI `voxloom integrations set` | 新增 `get_integrations`（只读状态，无密钥）、`set_integration_key`（`brave` / `exa` / `qca`，走 `fields` 安全输入窗） |
| **平台运行策略** | 仅 `get_platform_settings` | 新增 `set_web_access`（Direct + Undo）、`set_git_hosts`（Confirm）、`set_workspace_write_without_sandbox`（Confirm，清晰展示风险说明） |
| **A2A 远端 Agent 管理** | 无对话工具 | 新增 `preview_a2a_agent`、`import_a2a_agent`、`remove_a2a_agent`、`list_a2a_invites`、`revoke_a2a_invite`（详见第 6 节） |

### 5.4 Chat 界面的轻只读辅助（不喧宾夺主）

移除 `SkillsPage` 和 `McpPage` 之后，用户仍需要“一眼看清当前这个 Agent 有什么能力”。因此在 Chat 顶部 `ConversationHeader` 增加一个轻量的 **Agent 信息抽屉/弹窗（纯只读）**：
- 展示：当前模型/思考强度、已挂载 Skills、已挂载 MCP（含状态点）、工作区目录、定时任务数、是否已分享 A2A；
- 提供几个**预填对话按钮**（例如“安装新 Skill”、“添加 MCP 服务”、“调整指令/工作区”），点击后把自然语言意图填入 Composer，引导用户通过对话完成配置——既可发现、又不重复造表单。

---

## 6. 设计模块四：A2A 导出与导入完整闭环（远端 Provider 提供能力）

### 6.1 两种分享模型的清晰边界

用户在 Flybots 中分享一个 Agent 有两种本质不同的场景，UI 和概念必须对称且一目了然：

| 对比项 | 打包迁移（`.vxagent` Bundle） | 远程能力分享（A2A Connection） |
|---|---|---|
| **语义** | “把 Agent 的配方拷贝一份给你” | “我来托管运行，把它的能力通过 A2A 开放给你用” |
| **执行与算力** | 在**导入方本地**运行，消耗导入方的模型、Skills、知识库 | 全程在**远端 Provider 方**运行，模型、工具、Skills、知识库、私有数据均留在 Provider 侧 |
| **导出动作** | `Export .vxagent…`（保存本地文件） | `Share over A2A…`（复制连接 **或** 保存 `.a2a.json` 文件） |
| **导入动作** | 侧边栏 `Import…` → 选择 `.vxagent` | 侧边栏 `Import…` → 粘贴连接 / 选 `.a2a.json` / 输入 A2A Card URL（或直接对话导入） |
| **导入后形态** | 本地 `kind: "local"` Agent（导入方可自由改指令/换模型） | 远端 `kind: "a2a"` Agent（只读远端能力，**不可编辑本地模型/指令/技能**） |

### 6.2 核心架构决策：导入后的 A2A Agent 成为 VoxLoom `kind: "a2a"` 一等公民

当前 Flybots 导入 A2A 后只是写进 `settings.json` 的一个 `A2aBot`，导致两个致命缺陷：
1. **本地 Agent 看不见它**：你导入了同事分享的“数据分析专家 A2A Agent”，你自己的本地 Assistant 却无法在工作时通过 `agent_call` 调用它！
2. **体验割裂**：它在侧边栏另起一个顶层 Bot 分组，没有持久化聊天历史（刷新即消失），不能与本地 Agent 混编入 Team。

**新设计：统一将导入的 A2A Agent 注册到本机（或对应 SSH 节点）VoxLoom 中作为 `kind: "a2a"` Agent！**

```mermaid
sequenceDiagram
  actor Owner as Provider 方（分享者 Flybots）
  participant PV as Provider 侧 VoxLoom (A2A TLS Ingress)
  actor User as Consumer 方（导入者 Flybots）
  participant CV as Consumer 侧 VoxLoom

  Owner->>PV: POST /api/agent/v1/agents/:o/:a/a2a-invite (经原生弹窗确认)
  PV-->>Owner: { address, key, expiresAt }
  Owner-->>User: 复制 flybots.a2a.v1 连接文本 或 发送 .a2a.json 文件

  User->>CV: POST /api/agent/v1/a2a/preview { connection | cardUrl, key?, pin?, allowPrivate? }
  CV->>PV: TLS Pin 校验 + GET /.well-known/agent-card.json + ListTasks 验证 Key
  PV-->>CV: Agent Card (name, description, skills, capabilities)
  CV-->>User: 预览卡片（名称、远端能力标签、Provider 地址、有效期、证书指纹状态）

  User->>CV: 确认导入 -> POST /api/agent/v1/changes (import_a2a_agent + secret field key)
  CV-->>User: 创建 kind="a2a" Agent（加密存 Token 与 Pin，返回 AgentView）

  Note over User,PV: 导入后两种自然使用方式：
  User->>CV: ① 人直接聊天 POST /runs (agent=remoteA2a)
  CV->>PV: A2A SendMessage / Stream (携带 contextId 与 Bearer)
  PV-->>CV: 流式状态 / 回答 / 追问 / Artifact（本地持久化历史）
  CV-->>User: 标准 Agent API SSE 事件流

  User->>CV: ② 本地 Agent 自动协作 (agent_call -> remoteA2a)
  CV->>PV: A2aCallAdapter 发起 A2A 调用
  PV-->>CV: 远端执行结果回传给本地 Agent
```

### 6.3 导出侧增强（Provider 方）

1. **导出弹窗（取代“点一下静默写剪贴板”）**：
   - 保留原生二次确认（符合 `AGENTS.md` 安全不变量），确认后弹出清晰的 **Share over A2A** 面板：
     - **一键复制连接**（`flybots.a2a.v1` JSON，默认有效 14 天，可展示过期时间）
     - **保存为 `.a2a.json` 文件**（通过主进程原生保存对话框，0600 权限，方便通过聊天软件/邮件传输而不怕 JSON 被转义截断）
     - 展示可访问的 LAN/自定义地址与证书指纹摘要
2. **连接管理与吊销（放在 `Network` 页的 A2A 区块）**：
   - VoxLoom 新增：
     - `GET /api/agent/v1/a2a-invites`：列出当前账号下所有未过期的 `scope: "a2a"` 访问令牌（含对应 Agent 名、tokenId、创建时间、过期时间、最后使用时间 —— **永不返回明文 token**）。
     - `DELETE /api/agent/v1/a2a-invites/:tokenId`：立即吊销某个已发出的 A2A 连接。
   - 用户可在 `Network` 页（或直接在对话中说“撤销刚才分享给张三的那个 A2A 连接”）随时管理与吊销。
3. **局域网 / 自定义发布地址配置（`Network` 页）**：
   - 允许在多网卡环境（如同时连公司 VPN / Wi-Fi / 以太网）下选择 A2A 发布使用的网卡/地址或自定义公网反代地址（替代目前 `prepareA2aIdentity` 仅自动取第一个非内网 IPv4），以及可选固定端口。

### 6.4 导入侧增强（Consumer 方）

#### 1. 支持的三种导入输入（统一入口，自动识别）

在侧边栏 BotRail 底部（`+` 与 `Import…` 对称位置）点击 **Import Agent…**，打开统一导入对话框，支持：
- **标签 A — 接入远端 A2A Agent（能力由远端提供）**：
  - **一键读取剪贴板**（自动识别 `flybots.a2a.v1`）
  - **粘贴连接文本**（支持粘贴 `flybots.a2a.v1` JSON）
  - **选择 `.a2a.json` 文件**（通过主进程原生文件选择器读取，文件字节不进渲染进程）
  - **输入标准 A2A 地址**（任意符合 A2A 协议的 Agent Card URL，例如第三方或企业内部 A2A Agent；若需 Bearer Key，通过安全输入窗或主进程通道提交）
- **标签 B — 导入本地 `.vxagent` 副本（拷贝到本地运行）**：
  - 保留原有 `.vxagent` 预览 → 确认导入流程不变。

同时支持 **Chat 导入**：用户在对话里说“接入这个远端 A2A Agent `https://example.com/a2a/agents/helper`”，模型调用 `preview_a2a_agent` + `import_a2a_agent`（若需 Key 则触发安全输入窗）。

#### 2. 导入前预览（Preview → Confirm）

所有 A2A 导入在落库前必须经过主进程/VoxLoom 的预检预览，展示：
- 远端 Agent 名称与简介（从 Agent Card 读取，允许导入者本地自定义别名）
- 远端声明的 Skills / 能力列表（让用户明确知道“这个远端 Agent 擅长什么”）
- Provider 地址（Host + 端口）、是否局域网私有地址（若是则标明需显式同意 `allowPrivate`）、TLS 验证方式（CA 证书 vs 固定指纹 `pin`）
- 认证状态（无需密钥 / 密钥已验证通过）
- 明确说明：**“该 Agent 在远端 Provider 处执行，你的消息内容会发送给该远端服务；其模型与工具由远端提供。”**

#### 3. 导入后体验（Honest Remote Agent UX）

- **左侧 Agent 列表**：
  - 本地 Agent 与导入的 A2A Agent 位于同一 Agent 列表（可分组显示或带清晰 `A2A` / `Remote` 标签与 provider host 提示），用户一键即可点击开聊。
- **对话头部（`ConversationHeader`）**：
  - 对于 `kind: "a2a"` Agent：
    - **隐藏**本地 Model 选择器、Thinking Effort 选择器与 Management 开关（这些能力由远端 Provider 决定，且远端不可管理本地 VoxLoom）。
    - **显示**远端 Provider 信息条（`Remote · <host>`、声明的技能摘要、操作菜单：`Test connection` / `Refresh card` / `Update key` / `Remove`）。
- **本地 Agent 协作自动生效**：
  - 因为它是 VoxLoom 里的 `kind: "a2a"` Agent，本地其他 Agent 在 `agent_call.list` / `agent_call.find` 中自动可以看到它的名字、简介与能力，直接委派任务给它！
  - 在 Chat 时间线中，本地 Agent 调用该远端 A2A Agent 时，现有的 `Steps.tsx` 调用卡片会自动渲染出跨 Agent 委派记录（`remote: true` 已有字段支持！）。

### 6.5 VoxLoom 侧必须补齐的 4 个精确技术改造

1. **数据模型与凭证存储（`domain.ts`、`admin-service.ts`、`credential-store.ts`）**：
   - `AgentDefinition`（当 `kind === "a2a"` 时）新增两个可选字段：
     - `a2aCertPin?: string`（64 位小写 SHA-256 hex，仅限 HTTPS）
     - `a2aAllowPrivate?: boolean`（默认 `false`；设为 `true` 需 owner 显式确认，允许访问局域网 RFC1918 地址）
   - 复用现有 `CredentialStore.putA2aToken / getA2aToken` 加密存放 Bearer Token。
   - 当 `a2aAllowPrivate === true` 时，`isA2aCardUrl` / `validateCardUrl` / `checkOutboundUrl` 允许该 Agent 显式配置的私有局域网 IP（但仍禁止跨 origin 重定向和未授权 DNS 解析到内网地址）。
2. **TLS Pin 校验合入 `A2aCallAdapter`（`a2a-client.ts`）**：
   - 在 `A2aTarget` 中携带可选 `certPin?: string` 和 `allowPrivate?: boolean`。
   - 将 `flybots/src/main/a2a-connection.ts` 中的 `pinnedFetch` 逻辑下沉（或同构实现）到 VoxLoom 的 `a2a-client.ts`：当目标配置了 `certPin` 时，在 TLS `secureConnect` 阶段核对对端证书 SHA-256 指纹与有效期，不匹配立即销毁 socket，绝不发送任何 HTTP header 或 Bearer Token。
3. **支持用户直接向 `kind: "a2a"` Agent 发起 Run（打通 `console-server.ts`、`task-ops.ts`、`service.ts`）**：
   - 移除 `console-server.ts:1363` 与 `task-ops.ts:100` 对 `kind === "a2a"` 的一刀切 `NOT_FOUND` 拦截，改为**显式分派到 A2A Direct Run 适配器**：
     - 校验：`management` 强制为 `false`（远端 Agent 永不获得本地控制面权限）；不消耗本地 executor 资源。
     - 持久化：在本地会话（`agent.<agentId>`）写入标准 Run 记录，并持久化 `(conversationId -> remoteContextId)` 映射，使多轮对话在远端也能保持上下文。
     - 事件桥接：将远端 A2A SSE/轮询得到的 `working` / `status-update` / `artifact-update` / `input-required` / `completed` / `failed` / `canceled` 翻译为标准 Agent API `LoggedRunEvent`（`stage`、`body.commit`、`question`、`terminal`）。
     - 交互透传：`POST /runs/:id/reply` 转发为远端 `SendMessage(taskId, contextId)`；`POST /runs/:id/cancel` 转发为远端 `CancelTask(taskId)`。
4. **新增 Agent API v1 端点与 Control Tools**：
   - `POST /api/agent/v1/a2a/preview`（management preset）：校验证书 pin、拉取 Agent Card、可选 side-effect-free 验证 key，返回预览摘要（绝不回显 key）。
   - `GET /api/agent/v1/a2a-invites` & `DELETE /api/agent/v1/a2a-invites/:tokenId`：管理已分享出去的 A2A 邀请。
   - Catalog 新增（`search`/`invoke` + `/changes` 可用）：
     - `import_a2a_agent`（confirm 级，可选 secret field `bearerToken`；若为 `flybots.a2a.v1` 文件/剪贴板导入，主进程可先调用 preview 再把 key 经安全通道提交，不经渲染进程明文留存）
     - `refresh_a2a_agent`（刷新远端 Agent Card 与技能摘要）
     - `delete_agent` 复用现有删除能力（支持删除 `kind: "a2a"` Agent 并清理关联 token）
   - `GET /api/agent/v1/agents` 返回的 `kind: "a2a"` Agent 附带脱敏的 `a2aSummary: { host, skills, auth, pinned, reachable? }`，且 `callable.submitTask = true`！

### 6.6 现有 `settings.json` 中 `A2aBot` 的平滑过渡

- 已有用户如果在升级前通过旧版 `BotsView` 添加了 `settings.json.bots`（`A2aBot`）：
  - 当本地 VoxLoom 运行且具备 `a2aImport` 能力时，在启动时或导入面板中提供一次性平滑迁移（将旧 `A2aBot` 的 URL、名称、加密 key、pin 注册为本地 VoxLoom 的 `kind: "a2a"` Agent 并清理旧记录）；
  - 迁移期间旧记录仍可读可聊，不破坏存量用户数据。

---

## 7. 设计模块五：Bot Design & Team Quality 闭环（对标并超越 Grok Bots / Dr Eggbot 标准）

用户提出的 **Bot Design & Team Quality** 方法论（受 Grok Bots / Dr Eggbot v2 启发）代表了个人多 Agent 团队的完整产品级标准：**用对话完成“需求访谈 → 查重与职责边界定义 → Skills / Routines / Memory 分层落地 → 读回校验与代表性用例实测 → 持续反馈改进与团队协调”**。

### 7.1 逐项可行性盘点（基于现有代码事实）

**结论：完全可以做到，且在安全治理与本机执行力上比纯云端 Bot 更强。** VoxLoom 底层已具备约 75% 的能力，剩下的 25% 恰好与前面去 Console、宿主环境共享、Chat-First 配置高度重合：

| 目标能力 | 现有底座（已具备） | 精确缺口与本设计补齐方案 |
|---|---|---|
| **1. 读全盘现状（防重复造轮子）** | `list_agents`、`get_agent`（含完整 `definition`）、`list_library_skills`、`list_mcp_servers`、`list_memories(agent\|person)`、`agent_self.describe` | 补齐 3 个只读工具：<br>• `list_schedules(agentId?)`（跨 Agent 查看全部定时任务，不再局限于 `agent_self`）<br>• `list_teams` 开放到 chat（原为 MCP-only）<br>• `inspect_library_skill`（查看已装技能摘要/文件列表） |
| **2. Skills / Routines / Memory 职责分离** | • Skills：账号库 + Agent 技能包 + `host_skills.install`<br>• Memory：`scope: "agent"` + `scope: "person"` + Dream 整合<br>• Routines：`PersonalScheduleStore`（`once`/`interval`/`daily`/`weekly` + 时区）+ `attention_policy`（免打扰/去重/合并）+ `run_in_background` | **补齐 3 个核心断点**：<br>① **桌面会话投递 `destination: "agent_thread"`（关键！）**：当前 `self-schedule.ts` 的投递目标仅有 `task_page`（Console 网页）和钉钉会话。去内置网页后，必须新增 `agent_thread`（将定时任务与后台任务的结果直接写入该 Agent 在 Flybots 中的长期对话，并配合 `attention_policy` 触发桌面通知/未读标记）！<br>② **跨 Agent 定时任务管理**：在 `voxloom_admin` 中补齐 `create_schedule` / `update_schedule` / `pause_schedule` / `resume_schedule` / `delete_schedule` / `run_schedule_now`（显式指定目标 `agentId`，confirm 级，杜绝 Designer 把别人的定时任务建在自己名下！）。<br>③ **轻量事件/条件触发（Phase 5 演进）**：在时间触发之上，后续可扩展文件监听 / Webhook / A2A 入站 / 定时轮询条件触发（Condition-gated routine，满足条件才通知，配合现有 `attention_policy` 实现零噪音监控）。 |
| **3. 凭证安全与工具最小化** | Flybots **Secure-Input Window**（`fields`）+ `CredentialStore` + `secret_detected` 拦截；工具按 Agent 独立挂载 `skills`/`mcpServers` | 结合模块二（本机 `dws`/`a1`/`gh` 零配置沿用）与模块三（`stdio` + OAuth MCP），本机与云端工具链彻底打通。 |
| **4. 改造配置与不可越权治理** | **强于纯 Prompt 约束（宿主代码级强制）**：<br>• 所有扩权变更（`instructions`、`skills`、`mcpServers`、`delete_agent`）强制冻结为带 digest 的 **Change 卡片**，必须用户本人批准；<br>• 被委派运行（`agent_call` / `a2a` / `routine`）在 `admin-protocol.ts` 中**硬禁止**修改任何 Agent/账号配置，天然落实“不把另一个 Bot 的断言当用户授权、不静默扩权”。 | 补齐：`detach_agent_skills`、`update_library_skill`（支持从工作区更新已有库内技能版本，confirm 级）、Agent 完整可配项（`workspaceDirectories`、`limits`、`continuousTask`、`restore_agent_revision`）。 |
| **5. 读回校验 + 代表性用例安全实测** | `get_agent` 可读回最新 revision 与完整定义；本地 Agent 已可通过 `agent_call` 调用刚建好的目标 Agent 跑测试 | **新增安全测试模式 `agent_call(..., { dryRun: true })`（或 `test_agent` 工具）**：<br>• 以**只读安全模式**向目标 Agent 发送代表性测试用例（正常输入、缺数据、源冲突、失败场景）：允许读工具与推理，**自动拦截任何写工具/外部发送/状态变更**并记录拟调用的动作与参数作为验收证据；<br>• 实测后按“**已配置 / 已实测 / 仍阻塞**”三栏如实汇报。 |
| **6. 持续反馈闭环与循证改进** | 已有 `agent_record`（30天委派成功率与耗时）、`dream_report`、`memory_metrics`、`propose_skill_revision`、`revert_skill_revision`、`schedule_history` | 补齐 `list_agent_runs` / `get_run_summary`（只读查看授权 Agent 的近期运行状态、失败码、耗时与结果摘要），使 Agent 能基于真实运行证据提出改指令或改技能提案（依然经 Change 卡片由用户确认）。 |
| **7. 团队协调与 Bot Designer 方法论本身** | 已有 `AgentTeam`（`coordinator` + `members` + `role`/`whenToCall`/`expectedOutputs`）与 `agent_call` 协作协议；Flybots 已有简化版 `ONBOARDING_NOTE` | ① 开放 `list_teams` 并补齐 `create_team` / `update_team` / `delete_team` / `check_team` 进 chat；<br>② **内置标准方法论技能 `bot-designer`（内置只读系统技能）** + 升级 `ONBOARDING_NOTE`：把 10 步设计流程、Audit Checklist、团队协调纪律（一次一问、先读现状不重造、方法入 Skill / 事实入 Memory / 周期入 Routine、配完必须读回+实测、分开汇报已配/已测/阻塞、不越权改兄弟人设或删 Bot）沉淀为系统内置的对话工作法，任何具备管理权限的对话（或默认 Assistant / 新建 Agent 引导）均可直接按此标准设计、改造、审计整个 Bot 团队！ |

### 7.2 桌面 Routine / 后台任务回流体验（解决去 Console 后的关键闭环）

移除内置 VoxLoom 网页后，所有定时任务（Routines）与 `run_in_background` 后台任务的结果统一回流到 Flybots：
1. **VoxLoom 侧**：
   - `ScheduleDestination` 新增 `{ kind: "agent_thread"; conversationId: string }`（默认绑定目标 Agent 的长期会话 `agent.<agentId>`）。
   - `voxloom up` 模式下，`schedule_create` 与 `run_in_background` 默认 `destination` 为 `"agent_thread"`（而非 `"task_page"`）。
   - 定时任务触发后，产出的运行记录写入该 Agent 的长期会话（标记 `source: "schedule"` / `"background"`，附带 `scheduleId` 与触发时间），受该 Agent / 该 Schedule 的 `attention_policy`（免打扰时段、重复抑制、合并窗口）控制。
   - Agent API 新增 `GET /api/agent/v1/schedules`（只读列表，供 Agent 信息抽屉展示该 Agent 有哪些活跃定时任务）及主进程事件通知（或轮询增量），当有新的定时/后台结果落地时推送给 Flybots。
2. **Flybots 侧**：
   - 左侧 Agent 列表在有新的定时/后台结果到达时显示轻量未读圆点；
   - 可选发送一条原生 OS 桌面通知（遵循 `attention_policy`，免打扰时段静默），点击通知直接定位到该 Agent 对话中的对应结果；
   - 在对话流中以清晰标签区分“定时运行 / 后台任务”与“手动对话”回合，用户可直接在下方追问或让 Agent 调整该定时任务。

### 7.3 内置 `bot-designer` 方法论技能与升级后的 Onboarding

- **新建 Agent 引导升级（[onboarding.ts](file:///Users/flymj/workspace/code-base/fly-family/flybots/src/shared/onboarding.ts)）**：
  - 保留“一次只问一两个关键问题、不发长表单、从结果目标出发”的轻快体验；
  - 增加对“是否已有相似兄弟 Agent、是否需要把多步方法写成 Skill、是否需要定时 Routine、如何判定完成与防重复、配完自动读回校验并做安全测试”的完整引导，并删除“去 VoxLoom 里加密钥”的旧文案。
- **内置 `bot-designer` 技能（随 VoxLoom 个人模式内置）**：
  - 当用户对默认 Assistant（或专门的 Manager Bot）说“帮我设计一个管 PR/日报/客服/盯盘的 bot”或“帮我审计一下我现在的几个 bot 职责有没有重叠”时，模型自动遵循 10 步法 + Audit Checklist 执行：
    1. 先查现有 Agents / Skills / MCP / Schedules / Teams，判断是否复用已有专职 Agent；
    2. 访谈真实流程、数据源优先级、例外处理、完成判据与去重策略；
    3. 按职责分层配置：人设入 `instructions`、可复用方法入 `Skill`、个人/项目上下文入 `Memory`、周期意图入目标 Agent 名下的 `Routine`、协作关系入 `Team`；
    4. 逐项通过 Change 卡片（及必要时的安全输入窗）交由用户确认落地；
    5. 调用 `get_agent` / `schedule_get` / `test_mcp_server` 读回核验，用 `dryRun: true` 跑代表性用例测试，最后分开汇报 **已配置 / 已验证 / 仍阻塞**。

---

## 8. 安全不变量核查（对照 `AGENTS.md`）

| 不变量 | 本设计如何保持/演进 |
|---|---|
| **渲染进程不持有密钥、不直连外部 origin** | **严格保持**：Provider 管理迁入 Agent API；A2A `.a2a.json` / 剪贴板解析与 preview 全在主进程/VoxLoom 完成；MCP Token / stdio secret env / A2A 手动 Key 全部走独立沙箱的 **Secure-Input Window**；OAuth 仅由主进程唤起系统浏览器并由 loopback 接收回调。 |
| **文件字节不经过渲染进程** | **严格保持**：`.vxagent`、`.a2a.json` 的读写和本地 Skill 目录选择均通过主进程原生对话框完成；渲染进程只见文件名、大小与预览计划。 |
| **不嵌入 VoxLoom 源码，仅通过 SDK + CLI 交互** | **严格保持**：彻底移除对 `console-token` 的直接磁盘读取；所有新增能力通过 `@voxloom/agent-client`（`bun scripts/sync-agent-client.ts` 同步）和 `SidecarManager.cliCommand()` 交互。 |
| **远端 SSH 节点命令安全** | **严格保持**：仍由 `shared/remote-host.ts` 校验 host、命令由固定白名单词构成；远端环境继承由远端 `voxloom up --host-env` 进程自身探测完成，不向远程 shell 注入动态字符串。 |
| **宿主环境共享与隔离边界** | **明确分层**：`--host-env` 仅用于单用户个人模式（`voxloom up`，本就以用户自身 OS 权限运行）；多租户服务端（`voxloom serve` / `dedicated_executors`）保持原有隔离与 `personal-auth/` 不变；Flybots/VoxLoom 自身凭证绝不注入 executor shell 环境。 |
| **Bot 团队治理防越权** | **代码级强制**：被委派运行（`agent_call` / `a2a` / `routine`）严禁改写配置；任何扩权、删 Bot、改兄弟 Agent 人设或指令均强制经主人确认的 Change 卡片；测试模式 `dryRun: true` 强制阻断外部写副作用。 |

---

## 9. 分阶段实施路线图（双仓协同）

按“用户痛感最直接 → 架构收口 → A2A 闭环 → Chat 配置与 Bot Design 完整体”分为 4 个独立可验证的阶段：

### Phase 1（S1）：宿主环境原生共享 —— 让 `dws` / `a1` / `gh` 开箱即用
- **VoxLoom**：
  - `voxloom up` 默认启用 `--host-env`（新增 `--isolated-cli` 开关）；
  - `local-executor.ts`：`executorEnvironment()` 在 host-env 下改为黑名单继承 + 自补全 login shell PATH；
  - `executor-main.ts`：host-env 下跳过 `setupExecutorNativeCli` shim 劫持；
  - 新增 `host-tools-probe.ts`：只读探测本机已装 CLI（`dws`/`a1`/`gh`/`glab`/`gerrit`），自动注入对应 usage `SKILL.md` 与 host-env 上下文说明，隐藏/弱化 `connect_account`；
  - `GET /api/agent/v1/meta` 暴露只读 `hostEnvironment` 摘要。
- **Flybots**：
  - 新增 `src/main/host-env.ts`：启动前一次性探测用户 login shell 环境并传入 sidecar；
  - `SettingsPage` 增加“宿主环境”只读诊断块（显示模式、已探测到的 `dws`/`a1`/`gh` 等工具路径）。
- **验证**：在打包版 Flybots（非终端启动）中，直接让 Agent 运行 `dws` / `a1` / `gh`（无需任何 VoxLoom 绑定），验证直接复用用户本机登录态，且 `env` 中不包含 VoxLoom 内部密钥。

### Phase 2（S2）：彻底消灭内置网页 + 精简前端 + Models / Network 原生化 + Routine 桌面回流
- **VoxLoom**：
  - `voxloom up --no-web-ui` 关闭内置 Console/Workbench 网页路由；
  - Agent API v1 新增 `GET /providers`、`POST /providers/:id/discover`；Catalog 新增 `update_model_provider`、`remove_model_provider`；
  - `ScheduleDestination` 新增 `agent_thread`（个人模式 `schedule_create` / `run_in_background` 默认回流到目标 Agent 的长期对话，而非 Console 任务页）；新增 `GET /api/agent/v1/schedules`；
  - 消除个人模式下 `ApprovalCard` 落入 `consoleOnly` 的审批类型；
  - 更新 `@voxloom/agent-client`。
- **Flybots**：
  - `bun scripts/sync-agent-client.ts`；
  - 彻底删除 `openConsole` IPC、所有“Open Console”按钮/文案以及 `provider-admin.ts` 的 `console-token` 读取；
  - 移除 `SkillsPage.tsx`、`McpPage.tsx`、`BotsView.tsx`；
  - 新增 `NetworkPage.tsx`（Proxy 设置 + SSH Servers + A2A 发布开关与地址）；
  - `ModelsPage.tsx` 改走 Agent API（本地与远端 SSH 服务器均可用）；
  - `ConversationHeader` 增加只读 Agent 能力摘要抽屉（含活跃定时任务）+ “在对话中配置”快捷入口；支持定时/后台结果到达后的未读标记与桌面通知。
- **验证**：全仓库 grep 确认零 `openConsole` / `console-token` / `personal-login-link` 残留；Proxy 设置生效；远端 SSH 服务器可完整管理模型 Provider；定时任务与后台任务结果直接回流到 Flybots 对话。

### Phase 3（S3）：A2A 导出与导入对称闭环（`kind: "a2a"` 一等公民）
- **VoxLoom**：
  - `domain.ts` / `admin-service.ts`：`kind: "a2a"` 支持 `a2aCertPin`、`a2aAllowPrivate`；
  - `a2a-client.ts` / `net-policy.ts`：支持 TLS 证书 Pin 校验与显式授权的局域网私有 IP；
  - `service.ts` / `console-server.ts` / `task-ops.ts`：支持人直接向 `kind: "a2a"` Agent 发起对话 Run（含本地历史、多轮 `contextId`、`reply`、`cancel`）；
  - 新增 `POST /a2a/preview`、`GET/DELETE /a2a-invites` 与 Catalog 工具 `preview_a2a_agent` / `import_a2a_agent` / `refresh_a2a_agent` / `list_a2a_invites` / `revoke_a2a_invite`；
  - 更新 `@voxloom/agent-client`。
- **Flybots**：
  - 升级 `Share over A2A…` 为清晰分享对话框（复制连接 + 导出 `.a2a.json`），在 `Network` 页管理与吊销已签发邀请；
  - 侧边栏统一 `Import Agent…` 入口（支持 `.vxagent`、`.a2a.json`、剪贴板粘贴、标准 A2A Card URL，均先预览后确认）；
  - 选中 `kind: "a2a"` Agent 时 Honest UI（隐藏本地模型/管理控件，显示远端 Provider 卡片、测试/刷新/移除）；
  - 存量 `settings.json.bots` 平滑迁移提示。
- **验证**：两台局域网机器（或双实例）端到端测试：A 导出 `.a2a.json` / 复制连接 → B 导入预览并确认 → B 直接与该 Agent 对话（验证实际在 A 侧模型与工具执行）→ B 的本地 Assistant 通过 `agent_call` 委派子任务给该远端 Agent → A 在 Network 页吊销邀请后 B 调用被拒绝。

### Phase 4（S4）：Chat-First 配置彻底收口 & Bot Design / Team Quality 完整体
- **VoxLoom**：
  - `src/mcp/` 支持 `transport: "stdio"`（个人 host-env 模式）；Catalog 新增 `add_stdio_mcp_server`、`add_mcp_server_with_headers`、`add_oauth_mcp_server`、`start_mcp_oauth`、`update_mcp_server`；
  - Skills 补齐 `detach_agent_skills`、`inspect_library_skill`、`update_library_skill`、`install_library_skill({ localPath })`（host-env 模式 confirm 级）；
  - 跨 Agent Schedules 管理（`list_schedules` / `create_schedule` / `update_schedule` / `pause_schedule` / `resume_schedule` / `delete_schedule` / `run_schedule_now`，显式绑定目标 `agentId`）；
  - 补齐 Teams CRUD（`list_teams` 开放到 chat + `create_team` / `update_team` / `delete_team` / `check_team`）、Integrations 密钥配置、Agent 完整字段与 `restore_agent_revision`、Web Access / Git Hosts 配置；
  - 补齐质量闭环：`list_agent_runs` / `get_run_summary`（只读运行回顾）与 `agent_call(..., { dryRun: true })`（只读安全实测模式，拦截写副作用并返回拟调用证据）；
  - 内置 `bot-designer` 标准方法论技能，清理所有工具提示词中残留的 Console/Workbench 文案。
- **Flybots**：
  - `ChangeCard` 支持 OAuth 授权动作（安全打开外部授权 URL + loopback 自动回调刷新）；
  - 升级 `ONBOARDING_NOTE` 对齐 Bot Design & Team Quality 规范；
  - 全链路真实模型端到端验收：用纯对话让默认助手按 10 步法设计并配置一个新的专职 Bot（查重 → 写 Skill → 挂 stdio/OAuth MCP → 建目标 Bot 名下的 Routine → 读回核验 → `dryRun` 安全实测 → 组成 Team 协作）。

> **后续演进（Phase 5，可选）**：在时间触发 Routine 之上增加轻量**事件触发器**（本地目录 Watch、Webhook 触发、A2A 入站触发、条件门控定时轮询），把“event-driven intent”也补全到与云端自动化持平。

---

## 10. 待你确认的 5 个关键决策点

确认后即可按 S1 → S2 → S3 → S4 逐步双仓落地：

1. **前端页面收敛**：是否确认移除 `SkillsPage` / `McpPage` / `BotsView`，最终导航固定为 **Chat / Changes / Models / Network / Settings**，并在 Chat 顶部提供当前 Agent 的只读能力摘要抽屉？
2. **A2A 导入架构**：是否确认将导入的 A2A Agent 统一注册进本地 VoxLoom 作为 `kind: "a2a"` 一等公民（既可直接对话保留历史，也能被本地其他 Agent 通过 `agent_call` 调用）？
3. **宿主环境共享默认策略**：是否确认 `voxloom up` 个人模式默认开启 `--host-env`（直接继承用户 `PATH`/`HOME`/`dws`/`a1`/`gh` 等，不走 `personal-auth/`），同时保留 `--isolated-cli` 开关，且多租户 `voxloom serve` 保持原隔离不变？
4. **内置 Web UI 与 Routine 回流**：是否确认 Flybots 启动 sidecar 时固定传 `--no-web-ui`（彻底关闭内置网页并删除 `openConsole`），同时将个人模式下定时任务与后台任务的默认投递改为回流到 Flybots 对应 Agent 的对话（`agent_thread`）？
5. **Bot Design & Team Quality 目标纳入**：是否确认把 **内置 `bot-designer` 方法论技能 + 跨 Agent Routine 管理 + `dryRun` 安全实测 + 运行历史回看 + Teams 对话管理** 正式纳入 Phase 2/4 交付目标？
