// Pure human-intent monologue helpers shared by main, preload, renderer, and QCA/A2A UI.
// Zero Node or DOM APIs: turns live progress thoughts into a clean rolling 3-4 sentence inner monologue
// while keeping raw tool/skill/command plumbing, paths, code blocks, and secrets out of the surface.
import type { ActivityItemView } from "./model.ts"

export const MONOLOGUE_WINDOW = 4
export const MONOLOGUE_LINE_MAX = 200
export const MONOLOGUE_THOUGHT_MAX = 140
const MONOLOGUE_INPUT_MAX = 240
export const MONOLOGUE_HEADING = "思考与排查中"

const FENCE = /```|~~~/u
const HEADING = /^\s{0,3}#{1,6}\s/mu
const TABLE_ROW = /^\s*\|.*\|\s*$/mu
const LIST_ITEM = /^\s*(?:[-*•·]|\d+[.)、])\s+/gmu
const URL_LIKE = /https?:\/\/|\bwww\./iu
const HOST_PATH = [
  /(?:^|[\s(（"'`：:])\/(?:Users|home|private|var|tmp|etc|opt|usr|Library|root)\/[\w.~@-]+(?:\/[\w.~@-]*)*/u,
  /(?:^|[\s(（"'`：:])~\/[\w.~@-]+/u,
  /[A-Za-z]:\\[\w.~@-]+/u,
]
const INTERNAL_PLUMBING = /\b(?:mcp_[a-z0-9_-]{8,}|skill\.(?:search|activate|list_resources|read_resource)|control\.(?:submit_plan|update_plan_item)|agent_artifacts\.[a-z_]+)\b/iu
const SECRET_LIKE = /\b(?:sk-[A-Za-z0-9_-]{16,}|vlu_[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{12,})\b/u
const GENERIC_STAGE_LINES: ReadonlySet<string> = new Set([
  "started",
  "running tools",
  "tools returned",
  "writing the reply",
])

function splitSentences(text: string): string[] {
  return text
    .split(/\n+/u)
    .flatMap((line) => line.split(/(?<=[。！？])|(?<=[!?.])(?=\s|$)/u))
    .map((segment) => segment.trim())
    .filter((segment) => segment !== "")
}

function stripLeadingPrefix(line: string): string {
  return line
    .replace(/^(?:[\s\-•·*▶►→]|\p{Extended_Pictographic}|️|‍)+/u, "")
    .replace(/[：:]\s*$/u, "")
    .trim()
}

function clipThought(text: string, max = MONOLOGUE_THOUGHT_MAX): string {
  const chars = Array.from(text)
  if (chars.length <= max) return text
  for (let i = max - 1; i >= Math.max(20, max - 36); i -= 1) {
    const ch = chars[i]
    if (ch !== undefined && "。！？；".includes(ch)) return chars.slice(0, i + 1).join("").trim()
  }
  return `${chars.slice(0, max - 1).join("").trim()}…`
}

function joinSentences(sentences: readonly string[]): string {
  let out = ""
  for (const sentence of sentences) {
    if (out === "") out = sentence
    else if (/[。！？；，：]$/u.test(out)) out += sentence
    else out += ` ${sentence}`
  }
  return out
}

/** Bounds and sanitizes wire monologue lines crossing IPC/preload (never accepts arbitrary shapes). */
export function sanitizeWireMonologue(raw: unknown): readonly string[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: string[] = []
  for (const entry of raw.slice(-MONOLOGUE_WINDOW * 2)) {
    if (typeof entry !== "string") continue
    const clean = entry
      .replace(/[\u0000-\u001f\u007f-\u009f]/gu, " ")
      .replace(/\s+/gu, " ")
      .trim()
    if (clean === "" || SECRET_LIKE.test(clean)) continue
    const bounded = Array.from(clean).slice(0, MONOLOGUE_LINE_MAX).join("").trim()
    if (bounded !== "" && !out.includes(bounded)) out.push(bounded)
  }
  const window = out.slice(-MONOLOGUE_WINDOW)
  return window.length === 0 ? undefined : window
}

/** Validates and cleans one human-intent thought (1–3 sentences, <= 140 chars); rejects plumbing/drafts/paths/secrets. */
export function acceptMonologueLine(text: string): string | null {
  if (typeof text !== "string" || text.trim() === "") return null
  if (FENCE.test(text) || HEADING.test(text) || TABLE_ROW.test(text) || URL_LIKE.test(text)) return null
  if (HOST_PATH.some((pattern) => pattern.test(text))) return null
  if ((text.match(LIST_ITEM) ?? []).length >= 2) return null
  if (INTERNAL_PLUMBING.test(text) || SECRET_LIKE.test(text)) return null
  const sentences = splitSentences(text)
    .map((sentence) => stripLeadingPrefix(sentence.replace(/\s+/gu, " ").trim()))
    .filter((sentence) => sentence !== "")
  if (sentences.length === 0 || sentences.length > 3) return null
  const combined = joinSentences(sentences)
  const totalLen = Array.from(combined).length
  if (totalLen === 0 || totalLen > MONOLOGUE_INPUT_MAX) return null
  return clipThought(combined, MONOLOGUE_THOUGHT_MAX)
}

/** Filters, deduplicates, and returns the chronological rolling window (oldest -> newest) of up to `limit` thoughts. */
export function rollingMonologue(rawLines: readonly string[], limit = MONOLOGUE_WINDOW): string[] {
  const cap = Math.max(1, limit)
  const out: string[] = []
  for (const raw of rawLines) {
    const clean = acceptMonologueLine(raw)
    if (clean !== null && !out.includes(clean)) out.push(clean)
  }
  return out.slice(-cap)
}

function parseJsonObject(raw: string | undefined): Record<string, unknown> | null {
  if (raw === undefined) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null
  } catch {
    return null
  }
}

/**
 * Extracts human-intent rolling monologue lines from a run's activity items (plan milestones and clean thoughts only;
 * never exposes raw tool names, skill names, or command execution chatter).
 */
export function monologueFromActivityItems(items: readonly ActivityItemView[], limit = MONOLOGUE_WINDOW): string[] {
  const cap = Math.max(1, limit)
  const planTitles = new Map<string, string>()
  const out: string[] = []
  const push = (raw: unknown, prefix = ""): void => {
    if (typeof raw !== "string") return
    const accepted = acceptMonologueLine(raw)
    if (accepted === null) return
    const line = prefix === "" ? accepted : clipThought(`${prefix}${accepted}`, MONOLOGUE_THOUGHT_MAX)
    if (!out.includes(line)) out.push(line)
  }
  for (const item of items) {
    if (item.kind === "thinking") {
      push(item.text)
      continue
    }
    if (item.kind !== "tool" || item.phase !== "called") continue
    const lower = item.name.toLowerCase()
    const args = parseJsonObject(item.input)
    if (args === null) continue
    if (lower === "control.submit_plan" && Array.isArray(args.items)) {
      let activeTitle: string | null = null
      for (const rawEntry of args.items) {
        const entry = typeof rawEntry === "object" && rawEntry !== null && !Array.isArray(rawEntry) ? rawEntry as Record<string, unknown> : null
        if (entry === null) continue
        const id = typeof entry.id === "string" ? entry.id : ""
        const title = typeof entry.title === "string" ? acceptMonologueLine(entry.title) : null
        if (id !== "" && title !== null) planTitles.set(id, title)
        if (activeTitle === null && title !== null && (entry.status === "in_progress" || entry.status === "pending")) activeTitle = title
      }
      if (activeTitle !== null) push(activeTitle, "先着手：")
    } else if (lower === "control.update_plan_item") {
      const changes = Array.isArray(args.changes) ? args.changes : Array.isArray(args.items) ? args.items : [args]
      for (const rawChange of changes) {
        const change = typeof rawChange === "object" && rawChange !== null && !Array.isArray(rawChange) ? rawChange as Record<string, unknown> : null
        if (change === null) continue
        if (typeof change.note === "string" && change.note.trim() !== "") {
          push(change.note)
        } else if (change.status === "in_progress") {
          const id = typeof change.id === "string" ? change.id : ""
          const title = typeof change.title === "string" ? change.title : (id !== "" ? planTitles.get(id) : undefined)
          if (title !== undefined) push(title, "接着核查：")
        }
      }
    }
  }
  return out.slice(-cap)
}

const isGenericStage = (text: string): boolean => GENERIC_STAGE_LINES.has(text.trim().toLowerCase())

/**
 * Selects the rolling A2A stage/thought trace to display live (up to `limit` lines):
 * once the peer has emitted any concrete thought lines, generic stage markers ("Started", "Running tools", ...)
 * are suppressed so only meaningful human thoughts remain.
 */
export function selectA2aMonologueStages<T extends { text: string }>(stages: readonly T[], limit = MONOLOGUE_WINDOW): T[] {
  const cap = Math.max(1, limit)
  const concrete = stages.filter((item) => !isGenericStage(item.text))
  const source = concrete.length > 0 ? concrete : stages
  const deduped: T[] = []
  const seen = new Set<string>()
  for (const item of source) {
    const key = item.text.replace(/\s+/gu, " ").trim()
    if (key === "" || seen.has(key)) continue
    seen.add(key)
    deduped.push(item)
  }
  return deduped.slice(-cap)
}
