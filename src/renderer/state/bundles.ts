// The two bundle dialogs (export and import) as pure state machines, and the words they show. Effects (the IPC calls,
// closing) live in components/BundleDialogs.tsx and app.tsx. The page only ever holds what main sent back: a file name,
// a size, a plan and an opaque handle; never bytes, a path or a key.
import { engineWords } from "../../shared/engine-words.ts"
import type { BundleConfirmOutcome, BundleExportOutcome, BundleImportView, BundleKnowledgeChoice, BundleMemoryChoice, BundlePlanView, BundlePreviewOutcome, IpcError } from "../../shared/model.ts"

// ---------------------------------------------------------------- words

export const MEMORY_OPTIONS: ReadonlyArray<{ value: BundleMemoryChoice; label: string; sentence: string }> = [
  { value: "none", label: "No memory", sentence: "Nothing the Agent remembered leaves this machine." },
  { value: "agent", label: "This Agent's memory", sentence: "What this Agent learned is written into the file in plain text: anyone who gets the file can read it." },
  { value: "agent+person", label: "Plus personal facts", sentence: "Also facts about you, the owner (preferences, background): they are written into the file in plain text too." },
]

export const KNOWLEDGE_OPTIONS: ReadonlyArray<{ value: BundleKnowledgeChoice; label: string; sentence: string }> = [
  { value: "none", label: "No knowledge", sentence: "The file says nothing about the knowledge bases the Agent uses." },
  { value: "describe", label: "Descriptions only", sentence: "The file names each knowledge base and where it came from, so it can be set up again; the content itself never travels." },
]

export const NEVER_TRAVELS = "Never in the file: credentials and tokens, knowledge content, memory marked sensitive, raw conversations."
export const INTEGRITY_LINE = "The file is integrity-checked (sha256-pinned) but not signed: trust it only as much as where it came from."

/** An error in words, with what to do next. `where` decides what "not found" means. */
export function bundleErrorText(error: IpcError, where: "export" | "import"): string { return engineWords(bundleErrorWords(error, where)) }
function bundleErrorWords(error: IpcError, where: "export" | "import"): string {
  switch (error.code) {
    case "scope_required": return "This machine's VoxLoom sign-in is not allowed to move Agents: it needs a management key. Run `voxloom login` in a terminal, then try again."
    case "unauthorized": return "VoxLoom did not accept this machine's key. Run `voxloom login` in a terminal, then try again."
    case "not_found": return where === "export" ? "This Agent is not yours to export: only an Agent you own can be exported." : error.message
    case "payload_too_large": return error.message
    case "unsupported": case "unavailable": case "invalid_request": case "internal_error": return error.message
    default: return `${error.message} (${error.code})`
  }
}

export const PLAN_CHANGED_NOTICE = "The bundle or this installation changed since the plan was first shown. This is the plan now; check it before importing."

export interface PlanLine { tone: "plain" | "warn"; text: string }
export interface PlanSection { title: string; lines: PlanLine[] }

/** The plan in plain language. Every value comes from the file (untrusted) and is shown as text, never markup. */
export function describePlan(plan: BundlePlanView): PlanSection[] {
  const sections: PlanSection[] = []
  sections.push({ title: "Agent", lines: [{ tone: "plain", text: `A new Agent named “${plan.agentName}” will be created in your account. Nothing that exists is overwritten.` }] })
  sections.push({ title: "Skills", lines: plan.skills.length === 0 ? [{ tone: "plain", text: "No skills." }] : plan.skills.map((skill) => ({ tone: "plain" as const, text: skill.name })) })
  sections.push({
    title: "Tool servers",
    lines: plan.mcpServers.length === 0 ? [{ tone: "plain", text: "No tool servers." }] : plan.mcpServers.map((server) => {
      const access = server.readOnly ? "read-only" : "can write"
      const credential = server.credentialState === "credential_missing" ? " It arrives without credentials: add them in VoxLoom before it can be used." : ""
      const action = server.action === "reuse" ? " (an existing server with this address is reused)" : server.action === "rename" ? ` (created as ${server.localServerId}, the name was taken)` : ""
      return { tone: server.readOnly ? "plain" as const : "warn" as const, text: `${server.serverId} · ${server.url} · ${access}${action}.${credential}` }
    }),
  })
  const model = plan.model
  sections.push({
    title: "Model",
    lines: [{
      tone: model.resolution === "same" ? "plain" : "warn",
      text: model.resolution === "same" ? `${model.effective} (available here).`
        : model.resolution === "override" ? `${model.effective}, as chosen for this import (the file asked for ${model.requested}).`
          : `“${model.requested}” is not available here, so the Agent will use “${model.effective}” instead.${model.backup === null ? "" : ` Backup model: ${model.backup}.`}`,
    }],
  })
  sections.push({
    title: "Memory",
    lines: [{ tone: "plain", text: plan.memory === null ? "No memory in this file." : `${plan.memory.records} memory record${plan.memory.records === 1 ? "" : "s"} will be added (Agent ${plan.memory.agent}, personal ${plan.memory.person}).` }],
  })
  if (plan.knowledge.length > 0) {
    sections.push({
      title: "Knowledge",
      lines: [
        ...plan.knowledge.map((base) => ({ tone: "warn" as const, text: `“${base.name}” (${base.source}): not available here.` })),
        { tone: "plain", text: "Knowledge content never travels. After importing, set these up again in VoxLoom and attach them to the Agent." },
      ],
    })
  }
  if (plan.warnings.length > 0) sections.push({ title: "Warnings", lines: plan.warnings.map((warning) => ({ tone: "warn" as const, text: warning.detail === "" ? warning.code : `${warning.code}: ${warning.detail}` })) })
  sections.push({ title: "Integrity", lines: [{ tone: "plain", text: `${plan.integrity === "" ? "sha256-pinned, unsigned" : plan.integrity}. ${INTEGRITY_LINE}` }] })
  return sections
}

export function describeImported(result: BundleImportView): string[] {
  const lines = [`“${result.agent.name}” was created and selected.`]
  if (result.mcpServersWithoutCredential.length > 0) lines.push(`Add credentials in VoxLoom for: ${result.mcpServersWithoutCredential.join(", ")}.`)
  if (result.knowledgeToBind > 0) lines.push(`Set up ${result.knowledgeToBind} knowledge base${result.knowledgeToBind === 1 ? "" : "s"} again in VoxLoom and attach ${result.knowledgeToBind === 1 ? "it" : "them"} to the Agent.`)
  if (result.memory !== null) {
    const m = result.memory
    lines.push(m.state === "imported" ? `Memory: ${m.created} record${m.created === 1 ? "" : "s"} added${m.alreadyPresent > 0 ? `, ${m.alreadyPresent} already present` : ""}${m.refused > 0 ? `, ${m.refused} refused` : ""}.`
      : m.state === "skipped_feature_disabled" ? "Memory was skipped: this VoxLoom build has no personal memory." : "Memory could not be imported.")
  }
  for (const warning of result.warnings) lines.push(warning.detail === "" ? warning.code : `${warning.code}: ${warning.detail}`)
  return lines
}

// ---------------------------------------------------------------- export dialog

export interface ExportDialog {
  botId: string
  agent: { ownerAccountId: string; agentId: string; name: string }
  memory: BundleMemoryChoice
  knowledge: BundleKnowledgeChoice
  phase: "choose" | "saving" | "done"
  error: string | null
  saved: { fileName: string; size: number } | null
}
export type ExportState = ExportDialog | null

export type ExportAction =
  | { type: "open"; botId: string; agent: ExportDialog["agent"] }
  | { type: "memory"; value: BundleMemoryChoice }
  | { type: "knowledge"; value: BundleKnowledgeChoice }
  | { type: "saving" }
  | { type: "result"; outcome: BundleExportOutcome }
  | { type: "failed"; error: IpcError }
  | { type: "close" }

export function exportReducer(state: ExportState, action: ExportAction): ExportState {
  if (action.type === "open") return { botId: action.botId, agent: action.agent, memory: "none", knowledge: "none", phase: "choose", error: null, saved: null }
  if (state === null || action.type === "close") return null
  switch (action.type) {
    // Choices are fixed while a save is under way.
    case "memory": return state.phase === "choose" ? { ...state, memory: action.value } : state
    case "knowledge": return state.phase === "choose" ? { ...state, knowledge: action.value } : state
    case "saving": return state.phase === "choose" ? { ...state, phase: "saving", error: null } : state
    // The save dialog was cancelled: back to the choices, nothing to report.
    case "result": return state.phase !== "saving" ? state : action.outcome.saved ? { ...state, phase: "done", saved: { fileName: action.outcome.fileName, size: action.outcome.size } } : { ...state, phase: "choose" }
    case "failed": return state.phase !== "saving" ? state : { ...state, phase: "choose", error: bundleErrorText(action.error, "export") }
  }
}

// ---------------------------------------------------------------- import dialog

export interface ImportFile { handle: string; fileName: string; size: number; plan: BundlePlanView }
export interface ImportDialog {
  botId: string
  step: "picking" | "plan" | "importing" | "done" | "failed"
  file: ImportFile | null
  /** Shown above the plan (the plan changed since it was first shown). */
  notice: string | null
  error: string | null
  result: BundleImportView | null
}
export type ImportState = ImportDialog | null

export type ImportAction =
  | { type: "start"; botId: string }
  | { type: "previewed"; outcome: BundlePreviewOutcome }
  | { type: "preview_failed"; error: IpcError }
  | { type: "confirming" }
  | { type: "confirmed"; outcome: BundleConfirmOutcome }
  | { type: "confirm_failed"; error: IpcError }
  | { type: "close" }

export function importReducer(state: ImportState, action: ImportAction): ImportState {
  if (action.type === "start") return { botId: action.botId, step: "picking", file: null, notice: null, error: null, result: null }
  if (state === null || action.type === "close") return null
  switch (action.type) {
    case "previewed":
      if (state.step !== "picking") return state
      // The open dialog was cancelled: nothing was chosen, so there is nothing to show.
      if (action.outcome.status === "cancelled") return null
      return { ...state, step: "plan", file: { handle: action.outcome.handle, fileName: action.outcome.fileName, size: action.outcome.size, plan: action.outcome.plan } }
    case "preview_failed": return state.step !== "picking" ? state : { ...state, step: "failed", error: bundleErrorText(action.error, "import") }
    case "confirming": return state.step === "plan" ? { ...state, step: "importing", notice: null } : state
    case "confirmed":
      if (state.step !== "importing") return state
      if (action.outcome.status === "imported") return { ...state, step: "done", file: null, result: action.outcome.result }
      return { ...state, step: "plan", file: { handle: action.outcome.handle, fileName: action.outcome.fileName, size: action.outcome.size, plan: action.outcome.plan }, notice: PLAN_CHANGED_NOTICE }
    case "confirm_failed": return state.step !== "importing" ? state : { ...state, step: "failed", file: null, error: bundleErrorText(action.error, "import") }
  }
}

/** The handle main still holds for this dialog, to be dropped when the dialog closes (a confirmed or failed import already consumed it). */
export const pendingHandle = (state: ImportState): string | null => (state !== null && state.step === "plan" && state.file !== null ? state.file.handle : null)

export const formatSize = (bytes: number): string => (bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`)
