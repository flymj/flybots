// Group memory as the page sees it (design 2026-11-25-group-chat.md section 4, phase G3): the room's pins and pin proposals, the group's
// memory policy, an Agent's per-group memory settings, the Dream report's group sections, and the words for all of it. Free of Node and DOM
// APIs: it is bundled into the preload script and the renderer.
//
// What crosses is a whitelist, as for groups (shared/groups.ts): text bounded at the engine's own limits, enums this app knows (a value it
// does not know is dropped, never drawn), counts and display names of authors instead of account ids, no run id, no sequence-number list.
import type { AgentTarget } from "./ipc.ts"

export const MEMORY_LIMITS = {
  /** The engine's bound on a pin's text. */
  pinText: 1_000,
  pins: 100,
  proposals: 20,
  /** A Dream candidate's text (the engine keeps at most 1,000 characters of it). */
  candidateText: 1_000,
  sections: 10,
  candidates: 50,
  skipped: 20,
  authors: 16,
  name: 120,
  /** An id the engine mints (report, candidate, pin, entry): opaque, bounded, one token. */
  id: 128,
} as const

/** An id the engine mints for a pin, a report, a candidate or a memory entry: the page only sends it back. */
export const MEMORY_ID = /^[A-Za-z0-9_.:-]{1,128}$/u

export type GroupMemoryPolicy = "may_be_learnt" | "stays_here"
export const GROUP_MEMORY_POLICIES: readonly GroupMemoryPolicy[] = ["may_be_learnt", "stays_here"]
export type PromoteSetting = "ask" | "auto" | "never"
export const PROMOTE_SETTINGS: readonly PromoteSetting[] = ["ask", "auto", "never"]
export type OnLeaveSetting = "archive_30d" | "purge"
export const ON_LEAVE_SETTINGS: readonly OnLeaveSetting[] = ["archive_30d", "purge"]

/** A Dream candidate's state. `held` (kept in the notebook, not proposed) is never drawn. */
export type CandidateState = "proposed" | "probation" | "confirmed" | "rejected"
export const CANDIDATE_STATES: readonly CandidateState[] = ["proposed", "probation", "confirmed", "rejected"]
/** `room_logistics` is never proposed by the engine, so it is not drawn either. */
export type CandidateKind = "skill" | "owner_preference" | "world_fact" | "project_fact" | "person_at_work"
export const CANDIDATE_KINDS: readonly CandidateKind[] = ["skill", "owner_preference", "world_fact", "project_fact", "person_at_work"]
export type GateName = "policy" | "confidentiality" | "source_trust" | "corroboration" | "generality" | "other_people"
export const GATE_NAMES: readonly GateName[] = ["policy", "confidentiality", "source_trust", "corroboration", "generality", "other_people"]
export type SkippedReason = "no_new_notes" | "group_cap" | "group_gone" | "budget"
export const SKIPPED_REASONS: readonly SkippedReason[] = ["no_new_notes", "group_cap", "group_gone", "budget"]

// ---------------------------------------------------------------- pins

/** Who confirmed a pin: you, or another person of the group (by display name; no account id). */
export type PinConfirmerView = { kind: "you" } | { kind: "person"; name: string }
export interface PinView { pinId: string; text: string; addedSeq: number; confirmedBy: PinConfirmerView }
/** An Agent's proposal that waits for a person. `sources`: how many messages it cites (the numbers stay in the engine). */
export interface PinProposalView { pinId: string; text: string; proposer: AgentTarget; sources: number; proposedSeq: number }

/** What a group detail carries of its memory. `supported`: the engine says it has group memory (an older one says nothing: nothing is drawn). */
export interface GroupMemoryHeadView {
  supported: boolean
  policy: GroupMemoryPolicy
  pins: PinView[]
  proposals: PinProposalView[]
}
export const NO_MEMORY_HEAD: GroupMemoryHeadView = { supported: false, policy: "may_be_learnt", pins: [], proposals: [] }

// ---------------------------------------------------------------- settings

/** One of YOUR Agents in a group, with what its owner chose for the group's learning. `error`: its engine could not be asked (in words). */
export interface AgentGroupMemoryView {
  agent: AgentTarget
  name: string
  promote: PromoteSetting
  onLeave: OnLeaveSetting
  /** Whether the engine this Agent runs on has group memory at all. */
  supported: boolean
  error?: string
}
export interface GroupMemoryOverview { policy: GroupMemoryPolicy; supported: boolean; agents: AgentGroupMemoryView[] }

export interface ForgetView { notebook: boolean; candidates: number; promoted: number }

// ---------------------------------------------------------------- the Dream report

export type ProvenanceAuthorView = { kind: "you" | "person" | "agent"; name: string }
export interface DreamProvenanceView { seqs: number; days: number; chains: number; ownerConfirmed: boolean; authors: ProvenanceAuthorView[] }
export interface DreamGateView { gate: GateName; by: "code" | "model"; passed: boolean }
export interface DreamCandidateView {
  candidateId: string
  text: string
  kind: CandidateKind
  /** "People I work with" (what a colleague does at work, never an instruction). */
  people: boolean
  state: CandidateState
  /** Put into probation by `promote: auto` rather than by an approval. */
  auto: boolean
  /** The Agent's memory entry the promotion wrote (probation, confirmed): what `memory.shareable.set` names. */
  entryId: string | null
  provenance: DreamProvenanceView
  gates: DreamGateView[]
}
export interface DreamSectionView {
  groupId: string
  groupName: string
  memory: GroupMemoryPolicy
  promote: PromoteSetting
  consolidated: number
  held: number
  candidates: DreamCandidateView[]
}
export interface DreamSkippedView { groupId: string; groupName: string | null; reason: SkippedReason }
export interface DreamReportView {
  reportId: string
  day: string
  agent: AgentTarget
  sections: DreamSectionView[]
  skipped: DreamSkippedView[]
}

export interface DreamDecisionInput { reportId: string; decisions: Array<{ candidateId: string; decision: "approve" | "reject" }>; groupPolicy?: "never"; groupId?: string }
/** The engine's answer per candidate, with a refusal in words, and the report as it is now. */
export interface DreamDecisionView {
  results: Array<{ candidateId: string; decision: "approve" | "reject"; ok: boolean; state?: CandidateState; error?: string }>
  report: DreamReportView | null
}

export type ShareableChoice = null | "groups" | { groupId: string }

// ---------------------------------------------------------------- the app's own sentences

/** An engine without group memory. Put in the words of the engine in use (`engineWords`) before it is shown. */
export const NO_GROUP_MEMORY = "This engine does not keep what Agents learn in groups apart yet. Update VoxLoom (voxloom update), then reopen this page."
export const NOT_VOXLOOM_MEMORY = "Group memory is only available with a VoxLoom engine."
export const FORGET_NOT_CONFIRMED = "Nothing was removed: it was not confirmed."
/** The engine's closed refusal codes of a pin call, in words. */
export const PIN_TOOL_WORDS: Record<string, string> = {
  pin_limit: "The room already has the most pins it can hold (100). Remove one first.",
  pin_proposals_limit: "Too many proposals are waiting (20). Decide some of them first.",
  invalid_text: "That text cannot be pinned.",
  pin_not_found: "That pin is not there any more: someone decided it, or it was removed.",
  pin_text_changed: "The proposal changed while you looked at it. Read it again, then decide.",
}
export const PIN_NOT_FOUND = "That pin is not there any more: someone decided it, or it was removed."

export const POLICY_LABELS: Record<GroupMemoryPolicy, { label: string; sentence: string }> = {
  may_be_learnt: { label: "May be learnt", sentence: "What is said here may be learnt by members' Agents: each owner decides what an Agent keeps." },
  stays_here: { label: "Stays here", sentence: "What is said here stays here: no Agent carries anything from this group into its memory." },
}
export const PROMOTE_LABELS: Record<PromoteSetting, string> = { ask: "Ask me", auto: "Automatically for skills and facts", never: "Never" }
export const ON_LEAVE_LABELS: Record<OnLeaveSetting, string> = { archive_30d: "Keep 30 days", purge: "Delete" }
export const PROMOTE_NOTES: Record<PromoteSetting, string> = {
  ask: "At night the Agent proposes what it would like to remember from this group; you decide in its own conversation.",
  auto: "Skills and facts about the world go into its memory on probation without asking; anything else still asks you.",
  never: "Nothing from this group is proposed to you.",
}

export const KIND_WORDS: Record<CandidateKind, string> = {
  skill: "a skill",
  owner_preference: "something you prefer",
  world_fact: "a fact about the world",
  project_fact: "a fact about the project",
  person_at_work: "how a colleague works (kept apart, never an instruction)",
}
export const STATE_WORDS: Record<CandidateState, string> = {
  proposed: "waiting for you",
  probation: "on probation",
  confirmed: "confirmed",
  rejected: "rejected",
}
/** What a state means for the owner, in a sentence. */
export const STATE_NOTES: Record<CandidateState, string> = {
  proposed: "Not in its memory yet.",
  probation: "It will be confirmed after it proves useful, or approve it again to confirm now.",
  confirmed: "It is part of what the Agent remembers.",
  rejected: "It stays out of the Agent's memory and is not proposed again.",
}
export const SKIPPED_WORDS: Record<SkippedReason, string> = {
  no_new_notes: "nothing new since the last look",
  group_cap: "not looked at: the Agent reads the five most recently active groups each night",
  group_gone: "the group no longer exists",
  budget: "not looked at: the night's budget ran out",
}
export const GATE_WORDS: Record<GateName, string> = {
  policy: "the group and you allow it",
  confidentiality: "no secret in it",
  source_trust: "from someone it may trust",
  corroboration: "seen more than once",
  generality: "useful outside this group",
  other_people: "nothing private about others",
}
/** The engine's refusal of one decision, in words. */
export const DECISION_ERROR_WORDS: Record<string, string> = {
  group_stays_here: "This group's policy says what is said here stays here, so nothing can be taken from it.",
  owner_never: "You chose never to take anything from this group.",
  group_unavailable: "The group cannot be reached right now. Try again later.",
  already_decided: "This was decided already.",
}
export const decisionErrorText = (code: string | undefined): string => (code === undefined ? "This could not be decided." : DECISION_ERROR_WORDS[code] ?? "The engine refused this decision.")

function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "Someone"
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`
}

/** "You said this on 2 days", "You and Reviewer said this in 2 conversations", "Reviewer said this once": who, and how often. Counts and display names only. */
export function provenanceText(p: DreamProvenanceView): string {
  const names = p.authors.map((author) => (author.kind === "you" ? "You" : author.name))
  const who = names.length === 0 ? "This was noted" : `${listNames([...new Set(names)])} said this`
  const when = p.days >= 2 ? `on ${p.days} days` : p.chains >= 2 ? `in ${p.chains} separate conversations` : "once"
  return `${who} ${when}${p.ownerConfirmed ? "; you confirmed it" : ""}.`
}

/** Candidates still waiting for the owner, in the sections that allow a decision (not `stays_here`, not `never`). */
export function undecidedCandidates(report: DreamReportView | null): Array<{ section: DreamSectionView; candidate: DreamCandidateView }> {
  if (report === null) return []
  return report.sections.flatMap((section) => (section.memory !== "may_be_learnt" || section.promote === "never" ? [] : section.candidates.filter((candidate) => candidate.state === "proposed").map((candidate) => ({ section, candidate }))))
}
/** The sections the card speaks of: those with something still waiting. */
export function undecidedSections(report: DreamReportView | null): DreamSectionView[] {
  const waiting = undecidedCandidates(report)
  return report === null ? [] : report.sections.filter((section) => waiting.some((item) => item.section.groupId === section.groupId))
}
/** "From Release crew Builder would like to remember 3 things." */
export function dreamHeadline(groupName: string, agentName: string, count: number): string {
  return `From ${groupName} ${agentName} would like to remember ${count === 1 ? "1 thing" : `${count} things`}`
}

export const SHAREABLE_NOTE = "Which groups' runs may read this memory. A group run reads nothing of an Agent's memory unless you allow it here."
export function shareableValue(choice: ShareableChoice): string | null {
  return choice === null ? null : choice === "groups" ? "groups" : `group:${choice.groupId}`
}
export function shareableChoiceOf(value: string | null): ShareableChoice | undefined {
  if (value === null) return null
  if (value === "groups") return "groups"
  const match = /^group:([A-Za-z0-9_-]{26})$/u.exec(value)
  return match === null ? undefined : { groupId: match[1]! }
}
