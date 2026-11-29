import { randomUUID } from "node:crypto"
import { AgentApiError, type AgentBackend } from "../../vendor/voxloom-agent-client/src/index.ts"
import { AGENT_REF, OPAQUE_ID } from "../shared/ipc.ts"
import type { ServerPeerPairView } from "../shared/model.ts"
import { A2A_PIN } from "./a2a-connection.ts"
import type { A2aTransferService } from "./a2a-transfer.ts"
import type { BackendRegistry } from "./backends.ts"
import { peerEngineFingerprint } from "./peer-engine-identity.ts"
import {
  MAX_SERVER_PEER_CARDS, peerCardKey, peerPair, peerPairKey, type ServerPeerCard, type ServerPeerGrant, type ServerPeerPair, type ServerRecord, type SettingsStore,
} from "./settings.ts"
import { peerReceiptMatches, replicaName } from "./ssh-agent-cards.ts"
import type { PeerForward } from "./ssh-peer-forward.ts"

export interface PeerEndpoint {
  record: ServerRecord
  owner: string | undefined
  forwarding: boolean
  open(port: number, signal: AbortSignal): Promise<PeerForward>
}

interface Options {
  store: SettingsStore
  registry: Pick<BackendRegistry, "call">
  transfer?: Pick<A2aTransferService, "importSshCard" | "removeA2aAgent">
  endpoint(botId: string): PeerEndpoint | undefined
  confirm?(first: string, second: string): Promise<boolean>
  onChange(): void
  cardsChanged(botId: string): void
}

interface Route {
  controller: AbortController
  first: PeerEndpoint
  second: PeerEndpoint
  state: "connecting" | "ready"
  closed: Promise<unknown>
}

const hostKey = (left: string, right: string): string => JSON.stringify(left < right ? [left, right] : [right, left])
const cardHosts = (card: ServerPeerCard): string => hostKey(card.sourceHost, card.targetHost)
const TRY_AGAIN_MS = 5_000
const ONE_HOUR = 3_600_000

export class ServerPeerPairs {
  #running = false
  #timer: ReturnType<typeof setInterval> | undefined
  #routes = new Map<string, Route>()
  #tasks = new Map<string, Promise<void>>()
  #retiring = new Map<string, Promise<void>>()
  #problems = new Map<string, { text: string; retryAt: number }>()
  #confirmations = new Map<string, ServerPeerPair>()
  #removing = new Set<string>()
  #issuing = 0

  constructor(private readonly options: Options) {}

  views(): ServerPeerPairView[] {
    const { servers, serverPeerPairs, serverPeerCards } = this.options.store.read()
    const enrolled = servers.filter(row => row.collaborationPort !== undefined).sort((a, b) => a.id.localeCompare(b.id))
    const grants = new Set(serverPeerPairs.map(peerPairKey))
    return enrolled.flatMap((first, index) => enrolled.slice(index + 1).map(second => {
      const pair = peerPair(first.id, second.id)
      const key = hostKey(first.host, second.host)
      const enabled = grants.has(peerPairKey(pair))
      const route = this.#routes.get(key)
      const problem = this.#problems.get(key)
      if (!enabled) {
        return {
          ...pair, enabled, state: "off" as const,
          reason: this.#retiring.has(key) ? "Closing the private routes." : serverPeerCards.some(card => cardHosts(card) === key) ? "Access is closed. Agent Card cleanup will finish when both servers are reachable." : null,
        }
      }
      return {
        ...pair, enabled, state: problem !== undefined ? "failed" as const : route?.state ?? "connecting" as const,
        reason: problem?.text ?? null,
      }
    }))
  }

  async set(firstId: string, secondId: string, enabled: boolean): Promise<void> {
    const pair = peerPair(firstId, secondId)
    const first = this.options.endpoint(pair.firstBotId)
    const second = this.options.endpoint(pair.secondBotId)
    if (firstId === secondId || first?.record.collaborationPort === undefined || second?.record.collaborationPort === undefined
      || first.record.host === second.record.host || this.#removing.has(firstId) || this.#removing.has(secondId)) {
      throw new AgentApiError("not_found", "Choose two different enrolled SSH collaboration servers.", 404)
    }
    const key = hostKey(first.record.host, second.record.host)
    const id = peerPairKey(pair)
    if (!enabled) {
      this.#confirmations.delete(id)
      this.#dropGrant(pair)
      await this.#close(key)
      this.options.onChange()
      await this.#drain(key)
      return
    }
    if (this.#allowed(pair)) return
    if (this.options.confirm === undefined) throw new AgentApiError("not_granted", "Pairing needs a native confirmation.", 403)
    if (!this.#available(first) || !this.#available(second) || this.options.transfer === undefined) {
      throw new AgentApiError("unavailable", "Connect both servers and their SSH collaboration before pairing.", 0)
    }
    if (this.#confirmations.has(id)) throw new AgentApiError("busy", "This pair is already waiting for confirmation.", 0)
    this.#confirmations.set(id, pair)
    try {
      const [firstEngine, secondEngine] = await Promise.all([this.#engine(first), this.#engine(second)])
      if (this.#confirmations.get(id) !== pair) throw new AgentApiError("unavailable", "The servers changed. Review the current pair and try again.", 0)
      if (firstEngine !== undefined && firstEngine === secondEngine) throw new AgentApiError("invalid_request", "These destinations reach the same VoxLoom engine.", 0)
      if (!(await this.options.confirm(`${first.record.name} (${first.record.host})`, `${second.record.name} (${second.record.host})`))) {
        throw new AgentApiError("not_granted", "The pair was not confirmed.", 403)
      }
      const [againFirst, againSecond] = await Promise.all([this.#engine(first), this.#engine(second)])
      if (firstEngine !== againFirst || secondEngine !== againSecond || this.#confirmations.get(id) !== pair || this.#removing.has(firstId) || this.#removing.has(secondId)
        || !this.#same(first, this.options.endpoint(first.record.id)) || !this.#same(second, this.options.endpoint(second.record.id))) {
        throw new AgentApiError("unavailable", "The servers changed. Reconnect both servers and confirm the pair again.", 0)
      }
      const grant: ServerPeerGrant = {
        ...pair, firstOwner: first.owner!, secondOwner: second.owner!,
        ...(firstEngine === undefined ? {} : { firstEngine }),
        ...(secondEngine === undefined ? {} : { secondEngine }),
      }
      this.options.store.update(raw => { raw.serverPeerPairs = [...this.options.store.read().serverPeerPairs, grant] })
      this.options.onChange()
      this.changed()
    } finally {
      if (this.#confirmations.get(id) === pair) this.#confirmations.delete(id)
    }
  }

  start(): void {
    this.#running = true
    this.#timer ??= setInterval(() => this.changed(), TRY_AGAIN_MS)
    this.#timer.unref?.()
    this.changed()
  }

  async stop(): Promise<void> {
    this.#running = false
    clearInterval(this.#timer)
    this.#timer = undefined
    this.#confirmations.clear()
    for (const key of this.#routes.keys()) void this.#close(key)
    await Promise.all([...this.#tasks.values(), ...this.#retiring.values()])
  }

  /** Stop every route first, then clean while the removed server can still answer. */
  async remove(botId: string): Promise<void> {
    this.#removing.add(botId)
    for (const [key, pair] of this.#confirmations) {
      if (pair.firstBotId === botId || pair.secondBotId === botId) this.#confirmations.delete(key)
    }
    try {
      const { servers, serverPeerPairs, serverPeerCards } = this.options.store.read()
      const host = servers.find(server => server.id === botId)?.host
      if (host === undefined) return
      const affected = serverPeerPairs.filter(pair => pair.firstBotId === botId || pair.secondBotId === botId)
      this.options.store.update(raw => {
        raw.serverPeerPairs = serverPeerPairs.filter(pair => !affected.includes(pair))
      })
      const keys = new Set(servers.filter(server => server.host !== host).map(server => hostKey(host, server.host)))
      for (const card of serverPeerCards) if (card.sourceHost === host || card.targetHost === host) keys.add(cardHosts(card))
      await Promise.all([...keys].map(key => this.#close(key)))
      this.options.onChange()
      await Promise.all([...keys].map(key => this.#drain(key)))
    } finally {
      this.#removing.delete(botId)
    }
  }

  /** Also called when either endpoint stops or loses its base collaboration route. */
  changed(): void {
    for (const [key, route] of this.#routes) {
      if (!this.#same(route.first, this.options.endpoint(route.first.record.id))
        || !this.#same(route.second, this.options.endpoint(route.second.record.id))) void this.#close(key)
    }
    if (!this.#running) return
    const pairs = this.#pairsByHost()
    const keys = new Set([...pairs.keys(), ...this.options.store.read().serverPeerCards.map(cardHosts)])
    for (const key of keys) void this.#schedule(key)
  }

  #available(endpoint: PeerEndpoint): boolean { return endpoint.forwarding && endpoint.owner !== undefined && OPAQUE_ID.test(endpoint.owner) }

  #same(held: PeerEndpoint, current: PeerEndpoint | undefined): boolean {
    return current !== undefined && this.#available(current) && held.owner === current.owner
      && held.record.host === current.record.host && held.record.collaborationPort === current.record.collaborationPort
  }

  #allowed(pair: ServerPeerPair): boolean {
    return this.options.store.read().serverPeerPairs.some(grant => peerPairKey(grant) === peerPairKey(pair))
  }

  #sameGrant(wanted: ServerPeerGrant): boolean {
    return this.options.store.read().serverPeerPairs.some(grant => peerPairKey(grant) === peerPairKey(wanted)
      && grant.firstOwner === wanted.firstOwner && grant.secondOwner === wanted.secondOwner
      && grant.firstEngine === wanted.firstEngine && grant.secondEngine === wanted.secondEngine)
  }

  #dropGrant(pair: ServerPeerPair): void {
    this.options.store.update(raw => {
      raw.serverPeerPairs = this.options.store.read().serverPeerPairs.filter(grant => peerPairKey(grant) !== peerPairKey(pair))
    })
  }

  async #engine(endpoint: PeerEndpoint): Promise<string | undefined> {
    const { engine } = await this.options.registry.call(endpoint.record.id, backend => backend.meta())
    if (engine === undefined) return undefined
    return peerEngineFingerprint(engine)
  }

  #pairsByHost(): Map<string, ServerPeerGrant> {
    const { servers, serverPeerPairs } = this.options.store.read()
    const byId = new Map(servers.map(row => [row.id, row.host]))
    return new Map(serverPeerPairs.flatMap(pair => {
      const first = byId.get(pair.firstBotId)
      const second = byId.get(pair.secondBotId)
      return first === undefined || second === undefined ? [] : [[hostKey(first, second), pair]]
    }))
  }

  #close(key: string): Promise<void> {
    const route = this.#routes.get(key)
    if (route === undefined) return this.#retiring.get(key) ?? Promise.resolve()
    this.#routes.delete(key)
    route.controller.abort()
    const closed = route.closed.then(() => undefined).finally(() => { this.#retiring.delete(key) })
    this.#retiring.set(key, closed)
    return closed
  }

  async #drain(key: string): Promise<void> {
    await this.#tasks.get(key)
    await this.#schedule(key)
  }

  #schedule(key: string): Promise<void> {
    const existing = this.#tasks.get(key)
    if (existing !== undefined) return existing
    const task = this.#reconcile(key).catch(() => {
      this.#fail(key, "Agent Cards could not sync. Check both servers’ VoxLoom versions and reconnect.")
    }).finally(() => { this.#tasks.delete(key) })
    this.#tasks.set(key, task)
    return task
  }

  #fail(key: string, text: string): void {
    void this.#close(key)
    const previous = this.#problems.get(key)?.text
    this.#problems.set(key, { text, retryAt: Date.now() + TRY_AGAIN_MS })
    if (previous !== text) this.options.onChange()
  }

  #receipts(key: string): ServerPeerCard[] {
    return this.options.store.read().serverPeerCards.filter(card => cardHosts(card) === key)
  }

  #save(card: ServerPeerCard): void {
    this.options.store.update(raw => {
      const others = this.options.store.read().serverPeerCards.filter(row => peerCardKey(row) !== peerCardKey(card))
      raw.serverPeerCards = card.tokenId === null && card.targetRef === null && !card.lookupPending ? others : [...others, card]
    })
  }

  #byOwner(host: string, owner: string): PeerEndpoint | undefined {
    for (const row of this.options.store.read().servers) {
      if (row.host !== host) continue
      const endpoint = this.options.endpoint(row.id)
      if (endpoint?.owner === owner) return endpoint
    }
    return undefined
  }

  async #retire(card: ServerPeerCard): Promise<boolean> {
    let { tokenId, targetRef, lookupPending } = card
    if (tokenId !== null) {
      const source = this.#byOwner(card.sourceHost, card.sourceOwner)
      if (card.expiresAt <= Date.now()) tokenId = null
      else if (source !== undefined) {
        const token = tokenId
        try {
          await this.options.registry.call(source.record.id, async backend => {
            if (backend.revokeA2aInvite === undefined) throw new Error("VoxLoom cannot revoke the SSH invite.")
            await backend.revokeA2aInvite(token)
          })
          tokenId = null
        } catch (error) { if (error instanceof AgentApiError && (error.status === 404 || error.code === "not_found")) tokenId = null }
      }
    }
    if (tokenId !== card.tokenId) this.#save({ ...card, tokenId })
    if (targetRef !== null || lookupPending) {
      const target = this.#byOwner(card.targetHost, card.targetOwner)
      const transfer = this.options.transfer
      if (target !== undefined && transfer !== undefined) {
        try {
          const rows = await this.options.registry.call(target.record.id, backend => backend.agents())
          // Only a still-unresolved import needs marker-based discovery. A user may have copied the card since we stored its ref.
          const found = rows.filter(row => (card.targetRef === null || row.ref === card.targetRef)
            && peerReceiptMatches(row, { owner: card.targetOwner, port: card.sourcePort, marker: card.marker }))
          if (found.length > 1) throw new Error("The imported Agent Card cannot be uniquely identified.")
          const owned = found[0]
          if (owned !== undefined) await transfer.removeA2aAgent(target.record.id, owned.ref)
          else if (lookupPending && card.changeId !== undefined) {
            const settled = await this.options.registry.call(target.record.id, async backend => {
              if (backend.getChange === undefined) return false
              const change = await backend.getChange(card.changeId!)
              if (change.state !== "pending") return true
              if (change.tool !== "import_a2a_agent_with_key" || backend.decideChange === undefined) return false
              return (await backend.decideChange(change.changeId, { decision: "reject", digest: change.digest })).state !== "pending"
            })
            if (!settled) return false
          }
          targetRef = null
          lookupPending = false
        } catch (error) {
          if (error instanceof AgentApiError && error.code === "not_found") { targetRef = null; lookupPending = false }
        }
        if (targetRef === null && !lookupPending) this.options.cardsChanged(target.record.id)
      }
    }
    if (tokenId !== card.tokenId || targetRef !== card.targetRef || lookupPending !== card.lookupPending) {
      this.#save({ ...card, tokenId, targetRef, lookupPending })
      this.options.onChange()
    }
    return tokenId === null && targetRef === null && !lookupPending
  }

  async #reconcile(key: string): Promise<void> {
    await this.#retiring.get(key)
    const wanted = this.#pairsByHost().get(key)
    let route = this.#routes.get(key)
    if (route === undefined || wanted === undefined) {
      for (const receipt of this.#receipts(key)) await this.#retire(receipt)
    }
    if (wanted === undefined || !this.#running || !this.#sameGrant(wanted)) {
      this.#problems.delete(key)
      return
    }
    const first = this.options.endpoint(wanted.firstBotId)
    const second = this.options.endpoint(wanted.secondBotId)
    if (first?.record.collaborationPort === undefined || second?.record.collaborationPort === undefined
      || !this.#available(first) || !this.#available(second)) {
      this.#fail(key, "Connect both servers and their SSH collaboration to use this pair.")
      return
    }
    if (first.owner !== wanted.firstOwner || second.owner !== wanted.secondOwner) {
      this.#fail(key, "A signed-in account changed. Disconnect this pair and confirm it again.")
      return
    }
    const [firstEngine, secondEngine] = await Promise.all([this.#engine(first), this.#engine(second)])
    if (!this.#running || !this.#sameGrant(wanted)) return
    if (firstEngine !== wanted.firstEngine || secondEngine !== wanted.secondEngine) {
      this.#fail(key, "A VoxLoom engine identity changed. Disconnect this pair and confirm it again.")
      return
    }
    if (!this.#same(first, this.options.endpoint(first.record.id)) || !this.#same(second, this.options.endpoint(second.record.id))) return
    if (route === undefined) {
      if (this.#receipts(key).length > 0) {
        this.#fail(key, "Previous Agent Card access must finish cleanup. Sign in on both servers and reconnect.")
        return
      }
      if ((this.#problems.get(key)?.retryAt ?? 0) > Date.now()) return
      route = { first, second, state: "connecting", controller: new AbortController(), closed: Promise.resolve() }
      this.#routes.set(key, route)
      this.#problems.delete(key)
      const started = route
      const signal = started.controller.signal
      const connect = async (target: PeerEndpoint, port: number): Promise<PeerForward> => {
        const path = await target.open(port, signal)
        void path.closed.then(() => {
          if (this.#routes.get(key) === started) this.#fail(key, "The private SSH route dropped. Flybots will reconnect it.")
        })
        return path
      }
      const paths = [connect(first, second.record.collaborationPort), connect(second, first.record.collaborationPort)]
      started.closed = Promise.allSettled(paths.map(async path => await (await path).closed))
      this.options.onChange()
      try {
        await Promise.all(paths)
      } catch (error) {
        if (!signal.aborted) this.#fail(key, error instanceof Error ? error.message : "Could not open the private SSH route.")
        return
      }
      if (signal.aborted || !this.#sameGrant(wanted)) return
    }
    const current = route
    const live = () => this.#running && this.#routes.get(key) === current && this.#sameGrant(wanted)
      && this.#same(current.first, this.options.endpoint(current.first.record.id))
      && this.#same(current.second, this.options.endpoint(current.second.record.id))
    await this.#syncDirection(current.first, current.second, live)
    await this.#syncDirection(current.second, current.first, live)
    if (live() && current.state !== "ready") { current.state = "ready"; this.options.onChange() }
  }

  async #syncDirection(source: PeerEndpoint, target: PeerEndpoint, live: () => boolean): Promise<void> {
    const transfer = this.options.transfer
    const sourceOwner = source.owner
    const targetOwner = target.owner
    if (!live() || transfer === undefined || sourceOwner === undefined || targetOwner === undefined) return
    await this.options.registry.call(source.record.id, async backend => {
      if (backend.createA2aInvite === undefined || backend.revokeA2aInvite === undefined) throw new Error("Upgrade both VoxLoom engines.")
      const [rows, replicas] = await Promise.all([backend.agents(), this.options.registry.call(target.record.id, b => b.agents())])
      const owned = rows.filter(row => row.kind === "local" && row.enabled && row.ownerAccountId === sourceOwner
        && AGENT_REF.test(row.ref) && Number.isSafeInteger(row.revision) && row.revision >= 0)
      const targetRefs = new Set(replicas.filter(row => row.kind === "a2a" && row.ownerAccountId === targetOwner && row.enabled).map(row => row.ref))
      const known = this.options.store.read().serverPeerCards.filter(row => row.sourceHost === source.record.host && row.targetHost === target.record.host
        && row.sourceOwner === sourceOwner && row.targetOwner === targetOwner)
      for (const card of known) {
        if (!live()) return
        if (owned.some(row => row.ref === card.sourceRef && row.revision === card.revision && replicaName(row.name, source.record.name) === card.name)
          && card.targetRef !== null && targetRefs.has(card.targetRef) && card.tokenId !== null && card.expiresAt > Date.now() + ONE_HOUR) continue
        if (!await this.#retire(card)) throw new Error("Previous Agent Card access must finish cleanup.")
      }
      for (const row of owned) {
        if (!live()) return
        const stored = this.options.store.read().serverPeerCards
        if (stored.some(card => card.sourceHost === source.record.host && card.targetHost === target.record.host
          && card.sourceOwner === sourceOwner && card.targetOwner === targetOwner && card.sourceRef === row.ref)) continue
        if (stored.length + this.#issuing >= MAX_SERVER_PEER_CARDS) throw new Error("Too many Agent Cards are waiting for cleanup.")
        this.#issuing += 1
        try { await this.#issue(backend, source, target, sourceOwner, targetOwner, row, live, transfer) }
        finally { this.#issuing -= 1 }
      }
    })
  }

  async #issue(backend: AgentBackend, source: PeerEndpoint, target: PeerEndpoint, sourceOwner: string, targetOwner: string,
    row: Awaited<ReturnType<AgentBackend["agents"]>>[number], live: () => boolean, transfer: NonNullable<Options["transfer"]>): Promise<void> {
    const invite = await backend.createA2aInvite!({ ownerAccountId: sourceOwner, agentId: row.agentId }, row.revision, { ssh: true })
    if (invite.tokenId === undefined || !OPAQUE_ID.test(invite.tokenId)) {
      if (invite.tokenId !== undefined) await backend.revokeA2aInvite!(invite.tokenId).catch(() => undefined)
      throw new Error("VoxLoom did not identify the SSH Agent Card it issued.")
    }
    const name = replicaName(row.name, source.record.name)
    let receipt: ServerPeerCard = {
      sourceHost: source.record.host, targetHost: target.record.host, sourceOwner, targetOwner, sourceRef: row.ref, targetRef: null,
      sourcePort: source.record.collaborationPort!, marker: randomUUID().replaceAll("-", ""), lookupPending: false,
      tokenId: invite.tokenId, expiresAt: Number.isSafeInteger(invite.expiresAt) && invite.expiresAt > Date.now() ? invite.expiresAt : Number.MAX_SAFE_INTEGER,
      revision: row.revision, name,
    }
    try {
      this.#save(receipt)
      const expected = `https://127.0.0.1:${source.record.collaborationPort}/a2a/agents/${encodeURIComponent(row.agentId)}`
      if (!live() || invite.address !== expected || !A2A_PIN.test(invite.certPin ?? "")) throw new Error("The SSH invite identity could not be verified.")
      receipt = { ...receipt, lookupPending: true }
      this.#save(receipt)
      const ref = await transfer.importSshCard(target.record.id, name, invite, {
        owner: targetOwner, port: receipt.sourcePort, marker: receipt.marker,
        ...(row.publicProfile?.description === undefined ? {} : { description: row.publicProfile.description }),
        onChangeId: changeId => {
          if (!OPAQUE_ID.test(changeId)) throw new Error("VoxLoom did not identify the pending Agent Card import.")
          receipt = { ...receipt, changeId }
          this.#save(receipt)
          if (!live()) throw new Error("The peer connection changed before importing the Agent Card.")
        },
      })
      if (!AGENT_REF.test(ref)) throw new Error("VoxLoom did not identify the imported SSH Agent Card.")
      this.#save({ ...receipt, targetRef: ref, lookupPending: false })
      this.options.cardsChanged(target.record.id)
    } catch (error) {
      // The receipt survives a failed cleanup; a later route cannot reopen over it.
      await this.#retire(receipt)
      throw error
    }
  }
}
