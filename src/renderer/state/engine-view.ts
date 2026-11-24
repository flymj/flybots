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
  ["Configuration by conversation (Changes)", (c) => c.changes && c.management],
  ["Approvals decided in Flybots", (c) => c.hostApprovals],
  ["Skills library", (c) => c.librarySkills],
  ["MCP sign-in in the browser (OAuth)", (c) => c.mcpOAuth === true],
  ["Models and providers", (c) => c.models && c.providers === true],
  ["Routines", (c) => c.schedules === true],
  ["Run details (thinking, tools, Agent calls)", (c) => c.activity],
  ["Agent bundles (export / import)", (c) => c.bundles],
  ["Remote A2A Agents", (c) => c.a2aImport === true],
]

export function describeEngine(status: AppStatus | null, bot: BotView | null): EngineView {
  const title = bot?.server !== undefined ? `Engine (${bot.server})` : "Engine"
  if (status === null) return { title, summary: "Starting…", lines: [], warnings: [], features: null }
  const { sidecar } = status
  const warnings: string[] = []
  const lines: string[] = []
  let summary: string
  if (sidecar.remote !== undefined) {
    summary = `A copy of this Flybots' VoxLoom, started on ${sidecar.remote} over your ssh. It keeps its data in ~/.flybots/data there, apart from any VoxLoom that machine runs.`
  } else if (sidecar.bundled !== undefined) {
    summary = `The VoxLoom packaged with Flybots${sidecar.bundled.version === null ? "" : ` (${sidecar.bundled.version})`}, verified against its checksum. It is always started by Flybots and never replaced by another VoxLoom on this computer.`
    lines.push(`Data directory: ${status.dataDir ?? "Flybots' own"}`)
    if (status.engineCommand === true) lines.push("A `voxloom` command an Agent runs in its shell is this engine on this data directory, not another VoxLoom on your PATH.")
    if ((status.droppedEnv ?? []).length > 0) lines.push(`Not passed to it from your shell, because they wire another VoxLoom install: ${status.droppedEnv!.join(", ")}. To pass one on purpose, name it in FLYBOTS_VOXLOOM_ENV_KEEP.`)
  } else if (sidecar.state === "attached") {
    summary = "A VoxLoom that was already running on this computer; Flybots connected to it and will not stop it."
    warnings.push("This is not Flybots' own engine: its version, Agents, skills and settings are that VoxLoom's, and menus here follow what it can do.")
  } else if (sidecar.state === "not_installed") {
    summary = "No VoxLoom was found."
  } else {
    summary = "A VoxLoom binary you chose (Settings, FLYBOTS_VOXLOOM_BIN, or `voxloom` on PATH), not one packaged with Flybots."
    lines.push(`Data directory: ${status.dataDir ?? "VoxLoom's default (~/.voxloom), shared with any other VoxLoom you run"}`)
    warnings.push("This build runs a VoxLoom from outside the package: what the menus offer depends on that binary's version.")
  }
  lines.push(`Flybots ${status.versions.app} · SDK ${status.versions.sdk} · Agent API ${status.versions.apiMajor}.${status.versions.apiRevision}`)
  const capabilities = bot?.kind === "voxloom" ? bot.capabilities : null
  const features = capabilities === null || capabilities === undefined ? null : FEATURES.map(([label, has]) => ({ label, available: has(capabilities) }))
  if (features !== null && features.some((feature) => !feature.available)) warnings.push("This engine is older than this Flybots expects: the parts marked unavailable are hidden or read-only in the menus.")
  return { title, summary, lines, warnings, features }
}

/** Why a data directory the user typed is a bad idea for the packaged engine, or null. */
export function dataDirWarning(dataDir: string, packaged: boolean): string | null {
  const trimmed = dataDir.trim().replace(/\/+$/u, "")
  if (!packaged || trimmed === "") return null
  return /(^|\/)\.voxloom$/u.test(trimmed)
    ? "This looks like the data directory of a VoxLoom installed on this computer. Two engines must never run on one directory: stop that VoxLoom for good before you point Flybots at it, or move Agents with Export / Import instead."
    : null
}
