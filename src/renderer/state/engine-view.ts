// The Settings page's "Engine" card: which VoxLoom this window talks to, where it keeps its data, what was kept away from it,
// and what it can and cannot do. Two machines that show different menus do so because their engines differ, never because of
// the operating system: this card is where that difference can be read. Pure.
import type { AppStatus, BotView } from "../../shared/model.ts"

export interface EngineFeature { label: string; available: boolean }
export interface EngineView {
  title: string
  /** Whose engine it is, in one sentence. */
  summary: string
  lines: string[]
  /** A setting or an environment that makes this engine share state with another VoxLoom install. */
  warnings: string[]
  /** What this engine offers, each with whether it does (null: not known until the engine answers). */
  features: EngineFeature[] | null
}

const FEATURES: Array<[label: string, has: (c: NonNullable<BotView["capabilities"]>) => boolean]> = [
  ["通过对话修改配置", (c) => c.changes && c.management],
  ["在 Flybots 里审批", (c) => c.hostApprovals],
  ["技能库", (c) => c.librarySkills],
  ["在浏览器里登录工具（OAuth）", (c) => c.mcpOAuth === true],
  ["模型和服务商", (c) => c.models && c.providers === true],
  ["定时任务", (c) => c.schedules === true],
  ["运行过程（工具和 Agent 调用）", (c) => c.activity],
  ["导出和导入 Agent", (c) => c.bundles],
  ["远端 A2A Agent", (c) => c.a2aImport === true],
]

export function describeEngine(status: AppStatus | null, bot: BotView | null): EngineView {
  const title = bot?.server !== undefined ? `引擎（${bot.server}）` : "引擎"
  if (status === null) return { title, summary: "正在启动…", lines: [], warnings: [], features: null }
  const { sidecar } = status
  const warnings: string[] = []
  const lines: string[] = []
  let summary: string
  if (sidecar.remote !== undefined) {
    summary = `Flybots 自带的 VoxLoom，通过 ssh 在 ${sidecar.remote} 上运行。数据存在那台电脑的 ~/.flybots/data，和那里已有的 VoxLoom 分开。`
  } else if (sidecar.bundled !== undefined) {
    summary = `正在使用 Flybots 自带的 VoxLoom${sidecar.bundled.version === null ? "" : `（${sidecar.bundled.version}）`}，已通过完整性校验。它只由 Flybots 启动，不会换成电脑上的其他 VoxLoom。`
    lines.push(`数据目录：${status.dataDir ?? "Flybots 自己的目录"}`)
    if (status.engineCommand === true) lines.push("Agent 在终端里运行的 `voxloom` 命令就是这个引擎，用的也是这个数据目录，不是 PATH 里的其他 VoxLoom。")
    if ((status.droppedEnv ?? []).length > 0) lines.push(`这些环境变量属于其他 VoxLoom，没有传给它：${status.droppedEnv!.join(", ")}。确实需要时，把名字写进 FLYBOTS_VOXLOOM_ENV_KEEP。`)
  } else if (sidecar.state === "attached") {
    summary = "正在使用这台电脑上已经运行的 VoxLoom。Flybots 只是连接它，不会停止它。"
    warnings.push("这不是 Flybots 自带的引擎：版本、Agent、技能和设置都属于那个 VoxLoom，这里的菜单也取决于它支持什么。")
  } else if (sidecar.state === "not_installed") {
    summary = "没有找到 VoxLoom。"
  } else {
    summary = "正在使用你指定的 VoxLoom（来自这里的设置、FLYBOTS_VOXLOOM_BIN 或 PATH），不是 Flybots 自带的。"
    lines.push(`数据目录：${status.dataDir ?? "VoxLoom 默认目录（~/.voxloom），和你运行的其他 VoxLoom 共用"}`)
    warnings.push("引擎不是安装包自带的，菜单里有哪些功能取决于它的版本。")
  }
  lines.push(`Flybots ${status.versions.app} · SDK ${status.versions.sdk} · Agent API ${status.versions.apiMajor}.${status.versions.apiRevision}`)
  const capabilities = bot?.kind === "voxloom" ? bot.capabilities : null
  const features = capabilities === null || capabilities === undefined ? null : FEATURES.map(([label, has]) => ({ label, available: has(capabilities) }))
  if (features !== null && features.some((feature) => !feature.available)) warnings.push("这个引擎版本偏旧：标为不可用的功能会在菜单里隐藏或只能查看。")
  return { title, summary, lines, warnings, features }
}

/** Why a data directory the user typed is a bad idea for the packaged engine, or null. */
export function dataDirWarning(dataDir: string, packaged: boolean): string | null {
  const trimmed = dataDir.trim().replace(/\/+$/u, "")
  if (!packaged || trimmed === "") return null
  return /(^|\/)\.voxloom$/u.test(trimmed)
    ? "这看起来是电脑上另一个 VoxLoom 的数据目录。两个引擎不能同时用一个目录：请先彻底停掉那个 VoxLoom，或者改用导出和导入来搬 Agent。"
    : null
}
