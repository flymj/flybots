import type { BotView, HostEnvironmentToolView } from "../../shared/model.ts"

export interface HostEnvDiagnostics {
  title: string
  summary: string
  detail?: string
  tools: HostEnvironmentToolView[]
}

/** Projects a VoxLoom `BotView` into plain read-only host-environment diagnostics for the Settings page. */
export function describeHostEnvironment(bot: BotView | null | undefined): HostEnvDiagnostics {
  const hostSuffix = bot?.server !== undefined ? `（${bot.server}）` : ""
  const title = bot?.server !== undefined ? `本机命令行工具（${bot.server}）` : "本机命令行工具"
  if (bot === null || bot === undefined || bot.capabilities === null) {
    return {
      title,
      summary: `VoxLoom${hostSuffix} 运行后，这里会显示 Agent 能用的命令行工具。`,
      tools: [],
    }
  }
  const env = bot.hostEnvironment
  if (env === undefined) {
    return {
      title,
      summary: `这个版本的 VoxLoom${hostSuffix} 不提供命令行工具信息。`,
      detail: "更新 VoxLoom 后可以查看，并让 Agent 使用这些工具。",
      tools: [],
    }
  }
  if (env.mode === "isolated") {
    return {
      title,
      summary: `Agent 不能使用这台电脑的命令行工具${hostSuffix}。`,
      detail: "VoxLoom 启动时带了 --isolated-cli，所以环境变量和命令行工具不会提供给 Agent。",
      tools: [],
    }
  }
  return {
    title,
    summary: `Agent 可以使用这台电脑的命令行工具${hostSuffix}。`,
    detail: env.detectedTools.length === 0
      ? "Agent 沿用你登录终端的环境，但在 PATH 里没有找到 dws、a1、gh、glab 或 gerrit。"
      : "Agent 沿用你登录终端的环境，直接以你的登录身份使用这些工具：",
    tools: env.detectedTools,
  }
}
