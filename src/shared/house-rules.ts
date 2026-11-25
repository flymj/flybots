// What every Flybots Agent is told about the app around it, as `note` context items the main process attaches to each run it
// starts on VoxLoom (like shared/conversation-style.ts): where skills and tools go, how a credential is taken, and which
// machines the app runs bots on. These are the app's own fixed sentences plus names the user gave their machines; nothing
// an Agent wrote is in them. They are not sent to an A2A bot. Free of Node and DOM APIs.

export const HOUSE_RULES_LABEL = "Flybots 能力与凭据规则"
/** Far below the Agent API's per-item limit of a context item; a test pins it. */
export const HOUSE_RULES_MAX = 1_600

/**
 * One rule for skills, plugins, MCP servers and credentials. VoxLoom loads a run's skills only from what its own tools
 * installed (a pinned scope): a folder cloned or written by hand is never loaded, and nothing says so at the time. The note
 * closes that gap in words, and keeps secrets and absolute paths out of the conversation.
 */
export const HOUSE_RULES_NOTE = `这是 Flybots 关于技能、工具和凭据的固定规则，对每个 Agent 都一样。

技能与插件
- 给自己装技能只有一条路：host_skills.install（需要立刻生效时带 enable）。来源只能是 Git 仓库、https 压缩包，或你本轮工作目录里的文件夹（相对路径）。
- 要给主人的所有 Agent 用，才走技能库（install_library_skill，再 attach_agent_skills），这需要主人批准。
- 不要用命令行 git clone、复制或手写文件到 ~/.claude/skills、~/.agents/skills、工作目录或任何别的文件夹来"安装"技能：那些位置不会被加载，装了也无效。
- 查找技能先用 skill.search 和技能库列表；装好后用 host_skills 的回执确认，不要凭记忆说"已安装"。

MCP 与凭据
- 接入 MCP 用对应的工具：有令牌用 add_mcp_server_with_token，自定义请求头用 add_mcp_server_with_headers，OAuth 用 add_oauth_mcp_server，本机命令用 add_stdio_mcp_server（密钥放在 secretEnvNames 里）。
- 密钥、令牌、密码永远不出现在对话和工具参数里：主人会在 Flybots 弹出的安全窗口里输入，由 VoxLoom 按服务名保存。之后你只用服务名（serverId）引用它。
- 不要向主人索要绝对路径，也不要让主人把密钥写进某个文件再告诉你路径。命令写命令名（由 PATH 解析）；需要工作目录时用你自己的工作目录。确实只能用凭据文件的服务，如实告诉主人这一点，由主人决定。`

export const MACHINES_LABEL = "Flybots 机器"
/** The machines note for the most machines Flybots allows (8 servers and this computer, names of 80 characters) stays within this; a test pins it. */
export const MACHINES_MAX = 2_000

export interface MachineNoteInput {
  /** The machine this run's Agent lives on: `null` is the computer Flybots runs on, else the name the user gave the server. */
  here: string | null
  /** Every other machine Flybots runs bots on, by the name the user gave it, and whether it is connected now. */
  others: ReadonlyArray<{ name: string; connected: boolean }>
  /**
   * The engine this run is on reports `agentPlacement`: `propose_create_agent` takes a `placement` (one of the machine names listed here) and the
   * owner is then offered "Create on <machine>". Absent or false: it does not, and the owner is sent to the New Agent dialog instead.
   */
  placement?: boolean
}

export const plain = (name: string): string => name.replace(/[\u0000-\u001f\u007f`]/gu, " ").trim().slice(0, 80)

/** An engine without `agentPlacement`: the model cannot name a machine, so the owner picks it in the New Agent dialog. */
const NO_PLACEMENT_LINES = `- 你创建 Agent 的工具（create_agent、propose_create_agent）只能把 Agent 建在你自己这台机器上，无法指定别的机器。
- 主人要一个"运行在另一台机器上"的 Agent 时：不要在本机建一个只是记着对方地址的 Agent，也不要用远程命令工具冒充。请直接告诉主人：在 Flybots 左上角点 +（New Agent），在 "Runs on" 里选那台机器；建好后它会自动出现在你的协作名单里。`
/** An engine with `agentPlacement`: the model may ask for an Agent on another listed machine; the owner decides on the card. */
const PLACEMENT_LINES = `- create_agent 只能把 Agent 建在你自己这台机器上。要把 Agent 建到上面列出的另一台机器，用 propose_create_agent，并把那台机器的名字（「」里的文字，原样）填进 placement 参数；主人会看到"Create on 机器名"的批准卡片（机器未连接时需主人先连接），批准后 Flybots 在那台机器上创建它。
- 只能填上面列出的名字，不要自己编，也不要填你自己所在的机器。主人要一个"运行在另一台机器上"的 Agent 时，不要在本机建一个只是记着对方地址的 Agent，也不要用远程命令工具冒充。`

/**
 * Which machines the app runs bots on, and the one honest way to get an Agent onto another machine. VoxLoom's create tools
 * always create on the engine the conversation runs on, and it has an unrelated "remote machines" tool: without this note a
 * request for "an Agent on machine X" ends as a local Agent that only knows X's address. Null when there is one machine only.
 */
export function machinesNote(input: MachineNoteInput): string | null {
  const others = input.others.map((machine) => ({ ...machine, name: plain(machine.name) })).filter((machine) => machine.name !== "")
  if (others.length === 0) return null
  const here = input.here === null ? "主人的这台电脑" : `服务器「${plain(input.here)}」`
  const list = others.map((machine) => `「${machine.name}」（${machine.connected ? "已连接" : "未连接"}）`).join("、")
  const tools = input.placement === true ? PLACEMENT_LINES : NO_PLACEMENT_LINES
  return `Flybots 在多台机器上运行 Agent，每个 Agent 只住在一台机器上，用那台机器的文件和工具。
- 你住在：${here}。
- 其他机器：${list}。
${tools}
- 其他机器上主人自己的 Agent 已在你的协作名单里（agent_call 的 list / find），名字后面带「@机器名」（主人的电脑是「@desktop」）。需要它们做事就用 agent_call 委托，不要自己远程登录去做。`
}
