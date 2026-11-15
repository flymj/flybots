// Whether a run asks the server for the in-conversation control plane (`management: true`, design D5). Decided here, in
// the main process, from facts the page cannot forge: which window is calling, which kind of bot, what the server
// advertises and what the message carries. The page only reports the state of the conversation's switch.
import type { ManagementDecision } from "../shared/model.ts"
import type { Surface } from "../shared/ipc.ts"
import type { Features } from "./backends.ts"

export interface ManagementFacts {
  surface: Surface
  botKind: "voxloom" | "a2a"
  /** The conversation's management switch as the chat window reports it (default on there). */
  switchOn: boolean
  /** Context items the message carries (a selection, a file, the clipboard). */
  context: ReadonlyArray<{ kind: string }>
  /** Uploaded files. The app has none yet; the rule is here so the first one cannot slip past it. */
  uploads: number
  /** What the server advertises; read only when nothing else already decides it. */
  features(): Promise<Features>
}

/**
 * Order matters: a reason that holds whatever the server says (the window, the kind of bot, the user's own switch, what the
 * message carries) is reported before the capability is looked at, so a quick-ask run never costs a `meta()` call.
 */
export async function decideManagement(facts: ManagementFacts): Promise<ManagementDecision> {
  if (facts.botKind !== "voxloom") return { asked: false, reason: "not_voxloom" }
  if (facts.surface !== "main") return { asked: false, reason: "quick_ask" }
  if (!facts.switchOn) return { asked: false, reason: "switch_off" }
  // A selection or a file is text from outside the conversation: a model that reads it could be steered into configuration writes.
  if (facts.context.some((item) => item.kind === "selection" || item.kind === "file")) return { asked: false, reason: "context" }
  if (facts.uploads > 0) return { asked: false, reason: "upload" }
  return (await facts.features()).management ? { asked: true } : { asked: false, reason: "old_server" }
}
