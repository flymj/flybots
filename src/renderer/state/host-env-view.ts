import type { BotView, HostEnvironmentToolView } from "../../shared/model.ts"

export interface HostEnvDiagnostics {
  title: string
  summary: string
  detail?: string
  tools: HostEnvironmentToolView[]
}

/** Projects a VoxLoom `BotView` into plain read-only host-environment diagnostics for the Settings page. */
export function describeHostEnvironment(bot: BotView | null | undefined): HostEnvDiagnostics {
  const hostSuffix = bot?.server !== undefined ? ` on ${bot.server}` : ""
  const title = bot?.server !== undefined ? `Host environment (${bot.server})` : "Host environment"
  if (bot === null || bot === undefined || bot.capabilities === null) {
    return {
      title,
      summary: `Host environment diagnostics appear once VoxLoom${hostSuffix} is running.`,
      tools: [],
    }
  }
  const env = bot.hostEnvironment
  if (env === undefined) {
    return {
      title,
      summary: `This VoxLoom${hostSuffix} does not report host environment diagnostics.`,
      detail: "Update VoxLoom to inspect and enable native host CLI sharing.",
      tools: [],
    }
  }
  if (env.mode === "isolated") {
    return {
      title,
      summary: `Isolated CLI mode is active${hostSuffix}.`,
      detail: "VoxLoom was started with --isolated-cli, so host shell variables and CLI tools are not shared with Agents.",
      tools: [],
    }
  }
  return {
    title,
    summary: `Host CLI sharing is active${hostSuffix}.`,
    detail: env.detectedTools.length === 0
      ? "Agents inherit your login shell environment, though no known host CLIs (dws, a1, gh, glab, gerrit) were detected on PATH."
      : "Agents inherit your login shell environment and call these installed CLI tools directly with your own sign-in state:",
    tools: env.detectedTools,
  }
}
