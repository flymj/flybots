// Durable local store for imported A2A conversation history on desktop (`a2a-history.json`).
//
// Security boundary:
//  - Holds only sanitized conversation/message/file projections (`A2aBotHistorySnapshot`), never keys,
//    certificate pins, origins, URLs or auth headers.
//  - Every read and write runs through `sanitizeA2aHistoryMap` / `sanitizeA2aBotHistory`, enforcing
//    strict field whitelists and byte/count caps so corrupt or oversized data never bricks startup.
import {
  sanitizeA2aBotHistory,
  sanitizeA2aHistoryMap,
  type A2aBotHistorySnapshot,
  type A2aHistoryMap,
} from "../qca-ui/a2a-history.ts"
import type { SettingsIo } from "./settings.ts"

const STORE_VERSION = 1

export class A2aHistoryStore {
  readonly #io: SettingsIo

  constructor(io: SettingsIo) {
    this.#io = io
  }

  readAll(knownBotIds?: Iterable<string>): A2aHistoryMap {
    const all = this.#readRaw()
    if (!knownBotIds) return all
    const allowed = new Set(knownBotIds)
    const filtered: A2aHistoryMap = {}
    for (const [botId, snapshot] of Object.entries(all)) {
      if (allowed.has(botId)) filtered[botId] = snapshot
    }
    return filtered
  }

  saveBot(botId: string, snapshot: A2aBotHistorySnapshot): void {
    const clean = sanitizeA2aBotHistory(snapshot, botId)
    const all = this.#readRaw()
    if (clean === null || clean.conversations.length === 0) {
      if (!(botId in all)) return
      delete all[botId]
    } else {
      all[botId] = clean
    }
    this.#writeAll(all)
  }

  removeBot(botId: string): void {
    const all = this.#readRaw()
    if (!(botId in all)) return
    delete all[botId]
    this.#writeAll(all)
  }

  #readRaw(): A2aHistoryMap {
    const text = this.#io.read()
    if (!text) return {}
    try {
      const parsed = JSON.parse(text) as { version?: unknown; bots?: unknown } | null
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {}
      return sanitizeA2aHistoryMap(parsed.bots)
    } catch {
      return {}
    }
  }

  #writeAll(bots: A2aHistoryMap): void {
    this.#io.write(`${JSON.stringify({ version: STORE_VERSION, bots })}\n`)
  }
}
