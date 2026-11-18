import type { AgentExchangeView } from "../../shared/model.ts"
import type { DisplayBlock } from "./answer-stream.ts"

export interface ExchangeNote {
  kind: "exchange"
  key: string
  at: number
  text: string
  peerName: string
  peerRef: string
  status?: string
}

export function exchangeNotes(exchanges: readonly AgentExchangeView[]): ExchangeNote[] {
  return exchanges.flatMap(exchange => {
    const peerName = exchange.peerName ?? "另一个 Agent"
    const base = { kind: "exchange" as const, peerName, peerRef: exchange.peerRef }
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

type TimelineNotice = ExchangeNote | { kind: "steer"; key: string; at: number; text: string }

export function timelineBlocks(blocks: readonly DisplayBlock[], notices: readonly TimelineNotice[], finalAt: number): Array<DisplayBlock | TimelineNotice> {
  const at = (block: DisplayBlock | TimelineNotice) => "streaming" in block && block.streaming ? Number.MAX_SAFE_INTEGER : block.at ?? finalAt
  return [...blocks, ...notices].sort((a, b) => at(a) - at(b))
}
