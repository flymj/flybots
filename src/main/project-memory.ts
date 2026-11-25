// Group memory projections (phase G3): pins, pin proposals, the group's memory policy, an Agent's per-group settings and the Dream report.
// Whitelists and bounds everything the engine sends: text at the engine's own limits, enums this app knows (anything else is dropped),
// provenance as counts and display names (never an account id of another person, a run id or the list of sequence numbers).
import type { DreamReport, GroupMemorySettings, GroupView } from "../../vendor/voxloom-agent-client/src/index.ts"
import {
  CANDIDATE_KINDS, CANDIDATE_STATES, GATE_NAMES, GROUP_MEMORY_POLICIES, MEMORY_ID, MEMORY_LIMITS, NO_MEMORY_HEAD, ON_LEAVE_SETTINGS, PROMOTE_SETTINGS, SKIPPED_REASONS,
  type CandidateKind, type CandidateState, type DreamCandidateView, type DreamGateView, type DreamReportView, type DreamSectionView, type DreamSkippedView, type GateName,
  type GroupMemoryHeadView, type GroupMemoryPolicy, type OnLeaveSetting, type PinConfirmerView, type PinProposalView, type PinView, type PromoteSetting, type ProvenanceAuthorView, type SkippedReason,
} from "../shared/group-memory.ts"
import { GROUP_ID } from "../shared/groups.ts"
import type { AgentTarget } from "../shared/ipc.ts"
import { agentTarget, body, isYou, line, seqOf, type Own } from "./project.ts"

const record = (value: unknown): Record<string, unknown> => (typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {})
const oneOf = <T extends string>(list: readonly T[], value: unknown): T | null => ((list as readonly unknown[]).includes(value) ? value as T : null)
const memoryId = (value: unknown): string | null => (typeof value === "string" && MEMORY_ID.test(value) ? value : null)
const count = (value: unknown, max = 1_000_000): number => Math.min(seqOf(value), max)

/** Display names of a group's human members by account id: a person other than you is shown by name only. */
function humanNames(raw: GroupView): Map<string, string> {
  const names = new Map<string, string>()
  for (const member of Array.isArray(raw.members) ? raw.members : []) {
    const ref = record(member?.ref)
    if (ref.kind === "human" && typeof ref.accountId === "string") names.set(ref.accountId, line((member as { displayName?: unknown }).displayName, MEMORY_LIMITS.name, "A member"))
  }
  return names
}

/** The room's pins and pin proposals and its memory policy, from the group view. An engine that does not say (no `pins`) is `supported: false`. */
export function toGroupMemoryHead(raw: GroupView, own: Own): GroupMemoryHeadView {
  if (!Array.isArray(raw.pins) && !Array.isArray(raw.pinProposals)) return { ...NO_MEMORY_HEAD, policy: oneOf(GROUP_MEMORY_POLICIES, raw.settings?.memory) ?? "may_be_learnt" }
  const names = humanNames(raw)
  const pins = (Array.isArray(raw.pins) ? raw.pins : []).slice(0, MEMORY_LIMITS.pins).flatMap((pin): PinView[] => {
    const id = memoryId(pin?.pinId)
    const text = body(pin?.text, MEMORY_LIMITS.pinText).trim()
    if (id === null || text === "") return []
    const by = record(pin.confirmedBy)
    const confirmedBy: PinConfirmerView = isYou(by.accountId, own) ? { kind: "you" } : { kind: "person", name: names.get(by.accountId as string) ?? "A member" }
    return [{ pinId: id, text, addedSeq: seqOf(pin.addedSeq), confirmedBy }]
  })
  const proposals = (Array.isArray(raw.pinProposals) ? raw.pinProposals : []).slice(0, MEMORY_LIMITS.proposals).flatMap((proposal): PinProposalView[] => {
    const id = memoryId(proposal?.pinId)
    const text = body(proposal?.text, MEMORY_LIMITS.pinText).trim()
    const proposer = agentTarget(proposal?.proposer)
    if (id === null || text === "" || proposer === null) return []
    return [{ pinId: id, text, proposer, sources: Array.isArray(proposal.sources) ? Math.min(proposal.sources.length, 50) : 0, proposedSeq: seqOf(proposal.proposedSeq) }]
  })
  return { supported: true, policy: oneOf(GROUP_MEMORY_POLICIES, raw.settings?.memory) ?? "may_be_learnt", pins, proposals }
}

export interface AgentMemorySettingsView { promote: PromoteSetting; onLeave: OnLeaveSetting }
/** One Agent's per-group settings; a value this app does not know reads as the engine's default. */
export function toMemorySettingsView(raw: GroupMemorySettings): AgentMemorySettingsView {
  return { promote: oneOf(PROMOTE_SETTINGS, raw?.promote) ?? "ask", onLeave: oneOf(ON_LEAVE_SETTINGS, raw?.onLeave) ?? "archive_30d" }
}

/** How the candidates' authors are named: the group's own member names, looked up by the service per section. */
export interface AuthorNames { human(accountId: string): string | null; agent(agent: AgentTarget): string | null }
export const noAuthorNames: AuthorNames = { human: () => null, agent: () => null }

/** The member names of a group view, for the provenance of its candidates. */
export function authorNamesOf(raw: GroupView | null): AuthorNames {
  if (raw === null) return noAuthorNames
  const humans = humanNames(raw)
  const agents = new Map<string, string>()
  for (const member of Array.isArray(raw.members) ? raw.members : []) {
    const ref = agentTarget(member?.ref)
    if (ref !== null && record(member.ref).kind === "agent") agents.set(`${ref.ownerAccountId}\u0001${ref.agentId}`, line((member as { displayName?: unknown }).displayName, MEMORY_LIMITS.name, "An Agent"))
  }
  return { human: (id) => humans.get(id) ?? null, agent: (agent) => agents.get(`${agent.ownerAccountId}\u0001${agent.agentId}`) ?? null }
}

function authorView(raw: unknown, names: AuthorNames): ProvenanceAuthorView | null {
  const r = record(raw)
  if (r.kind === "human") {
    if (r.isOwner === true) return { kind: "you", name: "You" }
    return { kind: "person", name: (typeof r.accountId === "string" ? names.human(r.accountId) : null) ?? "Someone" }
  }
  if (r.kind === "agent") {
    const agent = agentTarget(r)
    return { kind: "agent", name: (agent === null ? null : names.agent(agent)) ?? "An Agent" }
  }
  return null
}

function candidateView(raw: unknown, names: AuthorNames): DreamCandidateView | null {
  const r = record(raw)
  const candidateId = memoryId(r.candidateId)
  const kind = oneOf<CandidateKind>(CANDIDATE_KINDS, r.kind)
  const state = oneOf<CandidateState>(CANDIDATE_STATES, r.state)
  const text = body(r.text, MEMORY_LIMITS.candidateText).trim()
  if (candidateId === null || kind === null || state === null || text === "") return null
  const provenance = record(r.provenance)
  const seen = new Set<string>()
  const authors = (Array.isArray(provenance.authors) ? provenance.authors : []).slice(0, MEMORY_LIMITS.authors).flatMap((item): ProvenanceAuthorView[] => {
    const view = authorView(item, names)
    if (view === null) return []
    const key = `${view.kind}\u0001${view.name}`
    if (seen.has(key)) return []
    seen.add(key)
    return [view]
  })
  const gates = (Array.isArray(r.gates) ? r.gates : []).slice(0, GATE_NAMES.length).flatMap((item): DreamGateView[] => {
    const g = record(item)
    const gate = oneOf<GateName>(GATE_NAMES, g.gate)
    return gate === null || (g.by !== "code" && g.by !== "model") ? [] : [{ gate, by: g.by, passed: g.passed === true }]
  })
  return {
    candidateId, text, kind, people: r.partition === "people" || kind === "person_at_work", state, auto: r.auto === true,
    entryId: memoryId(r.entryId),
    provenance: { seqs: count(provenance.seqs), days: count(provenance.days), chains: count(provenance.chains), ownerConfirmed: provenance.ownerConfirmed === true, authors },
    gates,
  }
}

/**
 * The group part of an Agent's Dream report, or null when no night looked at a group. `namesOf` gives the member names of one group (the
 * service reads the group once per section). Sections, candidates and skipped entries are bounded; a candidate with a kind or state this app
 * does not know is dropped (an engine that grows a new kind does not make the page draw it wrongly).
 */
export function toDreamReportView(report: DreamReport, agent: AgentTarget, namesOf: (groupId: string) => AuthorNames = () => noAuthorNames): DreamReportView | null {
  const groups = report?.groups
  const reportId = memoryId(groups?.reportId)
  if (groups === null || groups === undefined || reportId === null) return null
  const sections = (Array.isArray(groups.sections) ? groups.sections : []).slice(0, MEMORY_LIMITS.sections).flatMap((section): DreamSectionView[] => {
    const s = record(section)
    if (typeof s.groupId !== "string" || !GROUP_ID.test(s.groupId)) return []
    const names = namesOf(s.groupId)
    const candidates = (Array.isArray(s.candidates) ? s.candidates : []).slice(0, MEMORY_LIMITS.candidates).flatMap((item) => { const view = candidateView(item, names); return view === null ? [] : [view] })
    const held = record(s.held)
    return [{
      groupId: s.groupId, groupName: line(s.groupName, MEMORY_LIMITS.name, "Group"),
      memory: oneOf(GROUP_MEMORY_POLICIES, s.groupMemory) ?? "may_be_learnt", promote: oneOf(PROMOTE_SETTINGS, s.promote) ?? "ask",
      consolidated: count(s.consolidated), held: count(held.count), candidates,
    }]
  })
  const skipped = (Array.isArray(groups.skipped) ? groups.skipped : []).slice(0, MEMORY_LIMITS.skipped).flatMap((item): DreamSkippedView[] => {
    const s = record(item)
    const reason = oneOf<SkippedReason>(SKIPPED_REASONS, s.reason)
    if (reason === null || typeof s.groupId !== "string" || !GROUP_ID.test(s.groupId)) return []
    return [{ groupId: s.groupId, groupName: typeof s.groupName === "string" ? line(s.groupName, MEMORY_LIMITS.name) || null : null, reason }]
  })
  const day = typeof groups.day === "string" && /^\d{4}-\d{2}-\d{2}$/u.test(groups.day) ? groups.day : ""
  return { reportId, day, agent, sections, skipped }
}

/**
 * The body of a `pin.*` log event as the timeline draws it, or null when it is malformed (the event then keeps its place as `other`).
 * Who decided is you or a person (no account id; the display name is not in the event, so another person is "A member").
 */
export function toPinEvent(type: string, b: Record<string, any>, own: Own):
  | { type: "pin.proposed"; pinId: string; text: string; proposer: AgentTarget; sources: number }
  | { type: "pin.added"; pinId: string; text: string; by: PinConfirmerView }
  | { type: "pin.rejected"; pinId: string; by: PinConfirmerView }
  | { type: "pin.removed"; pinId: string; by: PinConfirmerView }
  | null {
  const pinId = memoryId(b?.pinId)
  if (pinId === null) return null
  const who = (raw: unknown): PinConfirmerView => { const r = record(raw); return isYou(r.accountId, own) ? { kind: "you" } : { kind: "person", name: "A member" } }
  if (type === "pin.proposed") {
    const proposer = agentTarget(b.proposer)
    const text = body(b.text, MEMORY_LIMITS.pinText).trim()
    return proposer === null || text === "" ? null : { type: "pin.proposed", pinId, text, proposer, sources: Array.isArray(b.sources) ? Math.min(b.sources.length, 50) : 0 }
  }
  if (type === "pin.added") { const text = body(b.text, MEMORY_LIMITS.pinText).trim(); return text === "" ? null : { type: "pin.added", pinId, text, by: who(b.confirmedBy) } }
  if (type === "pin.rejected") return { type: "pin.rejected", pinId, by: who(b.rejectedBy) }
  if (type === "pin.removed") return { type: "pin.removed", pinId, by: who(b.removedBy) }
  return null
}
