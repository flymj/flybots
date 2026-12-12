// A directed mDNS A lookup, not a directory of people or Agents. DNS is only a route hint:
// the very socket carrying HTTP must authenticate the previously shared certificate.
import { createHash, randomInt } from "node:crypto"
import { createSocket, type Socket } from "node:dgram"
import { networkInterfaces } from "node:os"
import { AUTHORITATIVE_ANSWER, decode, encode, type DecodedPacket } from "dns-packet"
import { A2A_PIN, listA2aHostCandidates, type A2aLookup } from "./a2a-connection.ts"
import { isA2aIPv4 } from "./a2a-dial.ts"

const MDNS = "224.0.0.251"
const PORT = 5353
const TTL = 10
const REFRESH_MS = 2_000

/** Mirrored by the native iOS transport. Neither a credential nor a substitute for verifying the pin. */
export function a2aLanName(pin: string): string {
  if (!A2A_PIN.test(pin)) throw new TypeError("Invalid A2A certificate fingerprint.")
  return "fb-" + createHash("sha256").update("flybots-a2a-v1:" + pin).digest("hex").slice(0, 24) + ".local"
}

export interface LanInterface { address: string; netmask: string }
export function primaryLan(read = networkInterfaces): LanInterface | null {
  try {
    const interfaces = read()
    for (const { name, address } of listA2aHostCandidates(interfaces)) {
      if (/^(?:(?:utun|tun|tap|wg|docker|veth|virbr|tailscale|awdl|llw)\d*|br-[a-f0-9]+)$/iu.test(name)) continue
      const item = interfaces[name]?.find(entry => entry.address === address)
      if (item && isA2aIPv4(address) && item.netmask !== "0.0.0.0" && item.netmask !== "255.255.255.255") return { address, netmask: item.netmask }
    }
  } catch { /* interface temporarily unavailable during reassociation */ }
  return null
}

function bits(ip: string): number {
  return ip.split(".").reduce((value, part) => (value << 8) | Number(part), 0)
}

export function onLink(lan: LanInterface, ip: string): boolean {
  if (!isA2aIPv4(ip)) return false
  const mask = bits(lan.netmask)
  const host = bits(ip) & ~mask
  return mask !== 0 && ((bits(ip) ^ bits(lan.address)) & mask) === 0
    && (mask === -1 || mask === -2 || (host !== 0 && host !== ~mask))
}

// Reject excessive section counts before the decoder allocates arrays for untrusted datagrams.
function packet(data: Buffer): DecodedPacket | null {
  if (data.length < 12 || data.length > 4096 || (data.readUInt16BE(2) & 0x7a0f) !== 0) return null
  for (let i = 4; i < 12; i += 2) if (data.readUInt16BE(i) > 32) return null
  try { return decode(data) } catch { return null }
}

function answer(name: string, address: string, ttl: number, queryId?: number): Buffer {
  const legacy = queryId !== undefined
  return encode({
    type: "response", flags: AUTHORITATIVE_ANSWER, id: queryId ?? 0,
    ...(legacy ? { questions: [{ type: "A", name }] } : {}),
    answers: [{ name, type: "A", data: address, flush: !legacy, ttl }],
  })
}

export function replyToQuery(name: string, lan: LanInterface, data: Buffer, peer: { address: string; port: number }): Buffer | null {
  if (peer.port < 1024 || !onLink(lan, peer.address)) return null
  const query = packet(data)
  if (query?.type !== "query" || !query.questions?.some(q =>
    q.name.toLowerCase() === name && (q.type === "A" || String(q.type) === "ANY")
      && (q.class === "IN" || String(q.class) === "UNKNOWN_32769"))) return null
  return answer(name, lan.address, TTL, peer.port === PORT ? undefined : query.id)
}

export function routeFromAnswer(name: string, lan: LanInterface, data: Buffer, peer: { address: string; port: number }, id: number): string | null {
  if (peer.port !== PORT || !onLink(lan, peer.address)) return null
  const response = packet(data)
  if (response?.type !== "response" || !response.flag_aa || response.id !== id) return null
  // The responder can only nominate itself, never persuade this machine to try an unrelated address.
  return response.answers?.some(a => a.type === "A" && a.class === "IN" && a.name.toLowerCase() === name
    && a.data === peer.address && (a.ttl ?? 0) > 0) ? peer.address : null
}

function close(socket: Socket): void {
  try { socket.close() } catch { /* already closed or failed to bind */ }
}

/** RFC 6762 legacy one-shot query. No system resolver or multicast listener required on the caller. */
async function queryLan(name: string, lan: LanInterface, signal: AbortSignal): Promise<string[]> {
  const id = randomInt(1, 65536)
  const query = encode({ type: "query", id, questions: [{ type: "A", name }] })
  return await new Promise<string[]>((resolve) => {
    const socket = createSocket("udp4")
    const routes = new Set<string>()
    let settled = false
    let retry: ReturnType<typeof setTimeout> | undefined
    let collect: ReturnType<typeof setTimeout> | undefined
    const done = () => {
      if (settled) return
      settled = true
      clearTimeout(deadline)
      clearTimeout(collect)
      clearTimeout(retry)
      signal.removeEventListener("abort", done)
      close(socket)
      resolve(signal.aborted ? [] : [...routes])
    }
    const deadline = setTimeout(done, 1_200)
    signal.addEventListener("abort", done, { once: true })
    socket.on("error", done)
    socket.on("message", (data, peer) => {
      const route = routeFromAnswer(name, lan, data, peer, id)
      if (route === null) return
      routes.add(route)
      if (routes.size >= 4) done()
      else collect ??= setTimeout(done, 100)
    })
    const send = () => {
      if (settled) return
      try { socket.send(query, PORT, MDNS, error => { if (error) done() }) } catch { done() }
    }
    const bound = () => {
      if (settled) return
      try {
        socket.setMulticastInterface(lan.address)
        socket.setMulticastTTL(255)
        retry = setTimeout(send, 500)
        send()
      } catch { done() }
    }
    try { socket.bind(0, lan.address, bound) } catch { done() }
  })
}

// Several Bots may belong to one listener. Share only the in-flight query.
// Cancelling one dial must never cancel discovery for another active dial.
type Search = { controller: AbortController; result: Promise<string[]>; users: number }
const searches = new Map<string, Search>()
export const lookupA2aLan: A2aLookup = async (pin, signal) => {
  const lan = primaryLan()
  if (!lan || signal.aborted || !A2A_PIN.test(pin)) return []
  const name = a2aLanName(pin)
  const key = [name, lan.address, lan.netmask].join("/")
  let search = searches.get(key)
  if (!search) {
    const controller = new AbortController()
    const result = queryLan(name, lan, controller.signal).catch(() => []).finally(() => {
      if (searches.get(key)?.controller === controller) searches.delete(key)
    })
    search = { controller, result, users: 0 }
    searches.set(key, search)
  }
  search.users++
  let abort: () => void
  try {
    return await new Promise<string[]>(resolve => {
      abort = () => resolve([])
      signal.addEventListener("abort", abort, { once: true })
      void search.result.then(routes => resolve(routes.slice()))
    })
  } finally {
    signal.removeEventListener("abort", abort!)
    if (--search.users === 0 && searches.get(key) === search) {
      searches.delete(key)
      search.controller.abort()
    }
  }
}

/** Only an owned, running, auto-addressed public listener advertises. Interface changes never restart the engine. */
export class A2aLanPublisher {
  #name: string | null = null
  #timer?: ReturnType<typeof setInterval>
  #binding: { lan: LanInterface; socket: Socket; ready: boolean } | null = null
  constructor(readonly network = primaryLan, readonly warn: () => void = () => {}) {}

  get status(): "off" | "offline" | "unavailable" | "active" {
    if (!this.#name) return "off"
    if (this.#binding?.ready) return "active"
    return this.network() ? "unavailable" : "offline"
  }

  publish(pin: string | null): void {
    const name = pin === null ? null : a2aLanName(pin)
    if (name === this.#name) return
    clearInterval(this.#timer)
    this.#withdraw()
    this.#name = name
    if (!name) return
    this.refresh()
    this.#timer = setInterval(() => this.refresh(), REFRESH_MS)
    this.#timer.unref?.()
  }

  #withdraw(): void {
    const old = this.#binding
    this.#binding = null
    if (!old) return
    if (old.ready && this.#name) {
      try {
        old.socket.send(answer(this.#name, old.lan.address, 0), PORT, MDNS, () => close(old.socket))
        return
      } catch { /* interface has already gone */ }
    }
    close(old.socket)
  }

  refresh(rejoin = false): void {
    const name = this.#name
    if (!name) return
    const lan = this.network()
    if (!rejoin && lan?.address === this.#binding?.lan.address && lan?.netmask === this.#binding?.lan.netmask) return
    this.#withdraw()
    if (!lan) return
    const socket = createSocket({ type: "udp4", reuseAddr: true })
    const binding = { lan, socket, ready: false }
    this.#binding = binding
    const fail = () => {
      if (binding !== this.#binding) return
      this.#binding = null
      close(socket)
      this.warn()
    }
    const send = (data: Buffer, port = PORT, host = MDNS) => {
      if (binding !== this.#binding || !binding.ready) return
      try { socket.send(data, port, host, error => { if (error) fail() }) } catch { fail() }
    }
    let lastMulticast = 0, windowStart = 0, replies = 0
    socket.on("error", fail)
    socket.on("message", (data, peer) => {
      if (binding !== this.#binding || !binding.ready) return
      const now = Date.now()
      if (now - windowStart >= 1000 || now < windowStart) { windowStart = now; replies = 0 }
      if (replies >= 32 || (peer.port === PORT && now - lastMulticast < 50)) return
      const result = replyToQuery(name, lan, data, peer)
      if (!result) return
      replies++
      if (peer.port === PORT) { lastMulticast = now; send(result) }
      else send(result, peer.port, peer.address)
    })
    const bound = () => {
      if (binding !== this.#binding) { close(socket); return }
      try {
        socket.addMembership(MDNS, lan.address)
        socket.setMulticastInterface(lan.address)
        socket.setMulticastTTL(255)
        socket.unref()
        binding.ready = true
        const announcement = answer(name, lan.address, TTL)
        send(announcement)
        setTimeout(() => send(announcement), 1000).unref?.()
      } catch { fail() }
    }
    try { socket.bind(PORT, "0.0.0.0", bound) } catch { fail() }
  }
}
