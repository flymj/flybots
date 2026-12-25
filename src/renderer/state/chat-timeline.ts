import type { AgentExchangeView } from "../../shared/model.ts"
import { displayBlocks, visibleCommits, type CommittedBlock, type DisplayBlock, type PendingBody } from "./answer-stream.ts"
import { afterSteer, type Turn } from "./chat.ts"

export interface ExchangeNote {
  kind: "exchange"
  key: string
  at: number
  text: string
  peerName: string
  peerRef: string
  status?: string
  /** A task this Agent was given and what it did about it: drawn as a card in place of the line. */
  task?: AgentExchangeView
}

export function exchangeNotes(exchanges: readonly AgentExchangeView[]): ExchangeNote[] {
  return exchanges.flatMap(exchange => {
    const peerName = exchange.peerName ?? "另一个 Agent"
    const base = { kind: "exchange" as const, peerName, peerRef: exchange.peerRef }
    // The asked Agent has no turn of its own here: one card, from the request to the answer, in place of a bare "message received".
    if (exchange.direction === "incoming" && exchange.request !== null) return [{ ...base, key: `${exchange.id}:task`, at: exchange.firstAt, text: "收到任务，来自", task: exchange }]
    const notes: ExchangeNote[] = [{ ...base, key: `${exchange.id}:first`, at: exchange.firstAt,
      text: exchange.direction === "outgoing" ? "已发消息给" : "收到消息，来自" }]
    if (exchange.count > 1) {
      notes.push({ ...base, key: `${exchange.id}:recap`, at: exchange.lastAt, text: `${exchange.count} 条消息往来：` })
    }
    if (exchange.state === "failed" || exchange.state === "cancelled") {
      notes[notes.length - 1]!.status = exchange.state === "failed" ? "这次往来未完成" : "已取消"
    }
    return notes
  }).sort((a, b) => a.at - b.at)
}

export function timelineBlocks(blocks: readonly DisplayBlock[], notices: readonly ExchangeNote[], finalAt: number): Array<DisplayBlock | ExchangeNote> {
  const at = (block: DisplayBlock | ExchangeNote) => "streaming" in block && block.streaming ? Number.MAX_SAFE_INTEGER : block.at ?? finalAt
  return [...blocks, ...notices].sort((a, b) => at(a) - at(b))
}

/** A pending output can span several user messages. Each reply owns only the text added since its start. */
function newText(body: PendingBody, prefixes: readonly PendingBody[]): string {
  const prefix = prefixes.find(item => item.outputId === body.outputId && item.startSeq === body.startSeq)
  return prefix && body.text.startsWith(prefix.text) ? body.text.slice(prefix.text.length) : body.text
}

export function chatReplies(turn: Turn): Array<{ key: string; input: string; at: number; blocks: DisplayBlock[] }> {
  const first = { key: turn.key, input: turn.input, at: turn.run?.createdAt ?? Infinity }
  const steers = turn.steers ?? []
  if (steers.length === 0) return [{ ...first, blocks: displayBlocks(turn.answer) }]

  const prompts = [first, ...steers.map(item => ({ key: item.id, input: item.input, at: item.at }))]
  const commits = prompts.map((): CommittedBlock[] => [])
  for (const block of turn.answer.commits) {
    const index = steers.findLastIndex(steer => afterSteer(block, steer)) + 1
    commits[index]!.push(block)
  }
  return prompts.map((prompt, index) => {
    const prefixes = steers[index - 1]?.pending ?? []
    const end = steers[index]
    let lastAnswer: { raw: string; shown: string } | undefined
    const parts = commits[index]!.map(block => {
      const text = !block.progress && lastAnswer?.raw === block.text ? lastAnswer.shown : newText(block, prefixes)
      if (!block.progress) lastAnswer = { raw: block.text, shown: text }
      return { ...block, text }
    })
    const pending = (end ? end.pending ?? [] : turn.answer.pending).map(body => ({ ...body, text: newText(body, prefixes) }))
    if (end) {
      for (const body of pending) parts.push({ ...body, progress: false, at: end.at })
    }
    return { ...prompt, blocks: displayBlocks({ blocks: visibleCommits(parts), pending: end ? [] : pending }) }
  })
}

/**
 * The answer blocks of a turn that showed another Agent's answer, without the Agent's bare `NO_REPLY` ("nothing to add"): the engine ends such a turn silent, but
 * the token streams in first and must not flash as a message. Anything else the Agent wrote stays.
 */
export function withoutSilentToken<T extends { kind: string; text: string }>(blocks: readonly T[], hasPeerReplies: boolean): readonly T[] {
  return hasPeerReplies ? blocks.filter(block => !(block.kind === "answer" && block.text.trim() === "NO_REPLY")) : blocks
}
