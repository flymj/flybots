// Pure helpers of the Bots view: form validation with the same address rule the main process applies, and the plain-words
// description of what a bot can do (from its capability flags, so the UI promises nothing the bot cannot do).
import { checkAgentUrl } from "../../shared/agent-url.ts"
import { checkAcpCommand, isAcpPresetId, type AcpPresetId } from "../../shared/acp.ts"
import type { BotTestResult, BotView } from "../../shared/model.ts"

export type BotFormCheck = { ok: true; name: string; agentUrl: string } | { ok: false; message: string }

export function checkBotForm(form: { name: string; agentUrl: string }): BotFormCheck {
  const name = form.name.trim()
  if (name === "") return { ok: false, message: "Give the bot a name." }
  if (name.length > 80) return { ok: false, message: "The name is too long (at most 80 characters)." }
  const url = checkAgentUrl(form.agentUrl)
  if (!url.ok) return { ok: false, message: url.message }
  return { ok: true, name, agentUrl: url.url }
}

export type AcpFormCheck = { ok: true; name: string; preset: AcpPresetId; command?: string } | { ok: false; message: string }

export function checkAcpForm(form: { name: string; preset: string; command: string }): AcpFormCheck {
  const name = form.name.trim()
  if (name === "") return { ok: false, message: "Give the bot a name." }
  if (name.length > 80) return { ok: false, message: "The name is too long (at most 80 characters)." }
  if (!isAcpPresetId(form.preset)) return { ok: false, message: "Choose which CLI to connect." }
  const command = checkAcpCommand(form.command.trim() === "" ? undefined : form.command)
  if (!command.ok) return { ok: false, message: command.message }
  return { ok: true, name, preset: form.preset, ...(command.value === undefined ? {} : { command: command.value }) }
}

/** What the bot offers, from `meta()` capabilities: nothing is claimed for a bot whose card could not be read. */
export function describeCapabilities(bot: BotView): string {
  const caps = bot.capabilities
  if (caps === null) return bot.kind === "voxloom" ? "" : "Capabilities unknown until its card can be read."
  const parts = [
    caps.streaming ? "Answers stream as they are written" : "Answers arrive as whole messages",
    caps.approvals ? "approvals can be decided here" : "no approvals in Flybots",
    caps.conversations ? "keeps conversations" : caps.taskGrouping ? "does not keep conversation history" : "no conversations",
  ]
  return `${parts.join(" · ")}.`
}

export function describeTest(result: BotTestResult): { tone: "ok" | "bad"; text: string } {
  if (!result.ok) return { tone: "bad", text: `${result.message}${result.code === "timeout" ? "" : ` (${result.code})`}` }
  const what = result.description === "" ? "" : ` — ${result.description}`
  const key = result.keyVerified ? " The key was accepted." : " The card is readable; whether a key is needed or accepted shows when you ask something."
  return { tone: "ok", text: `Reached "${result.name}"${what}.${key} ${result.streaming ? "It streams events." : "It is polled for results."}` }
}
