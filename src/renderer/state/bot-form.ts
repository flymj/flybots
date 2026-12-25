// Pure helpers of the Bots view: form validation with the same address rule the main process applies, and the plain-words
// description of what a bot can do (from its capability flags, so the UI promises nothing the bot cannot do).
import { checkAgentUrl } from "../../shared/agent-url.ts"
import type { BotTestResult, BotView } from "../../shared/model.ts"

export type BotFormCheck = { ok: true; name: string; agentUrl: string } | { ok: false; message: string }

export function checkBotForm(form: { name: string; agentUrl: string }): BotFormCheck {
  const name = form.name.trim()
  if (name === "") return { ok: false, message: "请填写名称。" }
  if (name.length > 80) return { ok: false, message: "名称最多 80 个字。" }
  const url = checkAgentUrl(form.agentUrl)
  if (!url.ok) return { ok: false, message: "地址要以 https:// 开头，本机的可以用 http://，里面不能带用户名和密码。" }
  return { ok: true, name, agentUrl: url.url }
}

/** What the bot offers, from `meta()` capabilities: nothing is claimed for a bot whose card could not be read. */
export function describeCapabilities(bot: BotView): string {
  const caps = bot.capabilities
  if (caps === null) return bot.kind === "voxloom" ? "" : "读到它的名片后，才知道它支持什么。"
  return `${[
    caps.streaming ? "边写边显示回答" : "写完后一次显示回答",
    caps.approvals ? "可以在这里审批" : "不支持在 Flybots 里审批",
    caps.conversations ? "保存对话" : caps.taskGrouping ? "不保存对话历史" : "没有对话",
  ].join("，")}。`
}

export function describeTest(result: BotTestResult): { tone: "ok" | "bad"; text: string } {
  if (!result.ok) return { tone: "bad", text: `没有连上：${result.message}${result.code === "timeout" ? "" : `（${result.code}）`}` }
  const what = result.description === "" ? "" : `：${result.description}`
  return { tone: "ok", text: `已连上“${result.name}”${what}。${result.keyVerified ? "密钥有效。" : "发消息时才知道是否需要密钥。"}` }
}
