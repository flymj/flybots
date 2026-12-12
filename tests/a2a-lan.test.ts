import { afterAll, describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { AUTHORITATIVE_ANSWER, decode, encode } from "dns-packet"
import { prepareA2aIdentity } from "../src/main/a2a-connection.ts"
import { prepareHosting } from "../src/main/a2a-hosting.ts"
import { A2aLanPublisher, a2aLanName, lookupA2aLan, onLink, primaryLan, replyToQuery, routeFromAnswer } from "../src/main/a2a-lan.ts"
import { cleanup, tempDir } from "./helpers.ts"

afterAll(cleanup)
const pin = "ab".repeat(32)
const name = a2aLanName(pin)
const owner = { address: "192.168.1.51", netmask: "255.255.255.0" }
const client = { ...owner, address: "192.168.1.24" }
const from = { address: client.address, port: 51283 }
const peer = { address: owner.address, port: 5353 }
const id = 454
const query = encode({ type: "query", id, questions: [{ type: "A", name }] })

describe("directed A2A mDNS", () => {
  test("the iOS/desktop alias and answer carry no credential, agent or port", () => {
    expect(name).toBe("fb-d2e4591732bbca4fb4cd03a9.local")
    expect(() => a2aLanName("fake")).toThrow()
    const reply = replyToQuery(name, owner, query, from)!
    expect(decode(reply)).toMatchObject({
      type: "response", flag_aa: true, id, questions: [{ type: "A", name }],
      answers: [{ type: "A", name, data: owner.address, ttl: 10, flush: false }],
      authorities: [], additionals: [],
    })
    expect(reply.toString()).not.toContain(pin)
    expect(routeFromAnswer(name, client, reply, peer, id)).toBe(owner.address)
    expect(replyToQuery("other.local", owner, query, from)).toBeNull()
    expect(replyToQuery(name, owner, encode({ questions: [{ name, type: "AAAA" }] }), from)).toBeNull()
    // A system resolver may request unicast via the class QU bit.
    const qu = Buffer.from(query)
    qu.writeUInt16BE(32769, qu.length - 2)
    const multicast = replyToQuery(name, owner, qu, { ...from, port: 5353 })!
    expect(decode(multicast)).toMatchObject({ id: 0, answers: [{ flush: true }] })
  })

  test("only an authoritative, on-link, matching, live A answer may suggest its own source", () => {
    const reply = replyToQuery(name, owner, query, from)!
    expect(routeFromAnswer(name, client, reply, peer, id + 1)).toBeNull()
    expect(routeFromAnswer(name, client, reply, { ...peer, port: 53 }, id)).toBeNull()
    expect(routeFromAnswer(name, client, reply, { ...peer, address: "192.168.1.10" }, id)).toBeNull()
    expect(routeFromAnswer(name, client, reply, { ...peer, address: "192.168.2.51" }, id)).toBeNull()
    expect(routeFromAnswer("other.local", client, reply, peer, id)).toBeNull()
    for (const [ttl, flags] of [[0, AUTHORITATIVE_ANSWER], [10, 0]] as const) {
      const data = encode({ type: "response", id, flags, answers: [{ type: "A", name, ttl, data: owner.address }] })
      expect(routeFromAnswer(name, client, data, peer, id)).toBeNull()
    }
    expect(replyToQuery(name, owner, query, { ...from, port: 53 })).toBeNull()
    expect(replyToQuery(name, owner, query, { ...from, address: "192.168.2.51" })).toBeNull()
    for (const ip of ["192.168.1.0", "192.168.1.255", "127.0.0.1", "224.0.0.251", "example.com"]) expect(onLink(owner, ip)).toBe(false)
    const many = Buffer.from(query)
    many.writeUInt16BE(65535, 4)
    const broken = Buffer.from(query)
    broken.writeUInt16BE(0xc00c, 12)
    for (const data of [Buffer.alloc(0), Buffer.alloc(4097), many, broken, query.subarray(0, 19)]) {
      expect(replyToQuery(name, owner, data, from)).toBeNull()
      expect(routeFromAnswer(name, client, data, peer, id)).toBeNull()
    }
  })

  test("no tunnel or container fallback when the LAN disappears, cancellation is local", async () => {
    const iface = { ...owner, family: "IPv4" as const, internal: false, cidr: null, mac: "00:00:00:00:00:00" }
    expect(primaryLan(() => ({ utun0: [iface], docker0: [iface] }))).toBeNull()
    expect(primaryLan(() => ({ en0: [iface] }))).toEqual(owner)
    expect(primaryLan(() => { throw new Error("offline") })).toBeNull()
    const publisher = new A2aLanPublisher(() => null)
    publisher.publish(pin)
    expect(publisher.status).toBe("offline")
    publisher.publish(null)
    expect(publisher.status).toBe("off")
    expect(await lookupA2aLan(pin, AbortSignal.abort())).toEqual([])
  })
})

describe("A2A invitation audience", () => {
  test("first launch offline, DHCP and restart keep one TLS identity and audience", () => {
    const dir = tempDir()
    let ip: string | undefined
    const prepare = () => prepareHosting(dir, undefined, 47822, () => ip)!
    const original = prepare()
    expect(original.origin).toBe("https://" + a2aLanName(original.pin) + ":47822")
    expect(original.liveOrigin!()).toBeNull()
    ip = owner.address
    expect(original.liveOrigin!()).toBe("https://192.168.1.51:47822")
    ip = client.address
    expect(original.liveOrigin!()).toBe("https://192.168.1.24:47822")
    expect(prepare().origin).toBe(original.origin)
    expect(readFileSync(join(dir, "automatic-host"), "utf8")).toBe(a2aLanName(original.pin) + "\n")
    const manual = prepareHosting(dir, "my-host.example.org", 47822)!
    expect(manual.origin).toBe("https://my-host.example.org:47822")
    expect(manual.liveOrigin).toBeUndefined()
    expect(prepare().origin).toBe(original.origin)
  })
  test("an offline upgrade can recover the old audience via the owner API on the next restart", () => {
    const dir = tempDir()
    const old = prepareA2aIdentity(dir, owner.address)!
    const offline = prepareHosting(dir, undefined, 47822, () => undefined)!
    const invite = { agentRef: "a/b", agentName: "A", tokenId: "test", audience: old.origin, revokedAt: null,
      createdAt: Date.now(), lastUsedAt: null, expiresAt: Date.now() + 60_000 }
    offline.upgrade!([{ ...invite, audience: "invalid" }, invite,
      { ...invite, audience: "https://10.10.1.2:47823" }, { ...invite, audience: "https://non-lan.example:47822" }])
    const recovered = prepareHosting(dir, undefined, 47822, () => client.address)!
    expect(recovered.origin).toBe(old.origin)
    expect(recovered.liveOrigin!()).toBe("https://192.168.1.24:47822")
  })
  test("interrupted offline upgrades retry the owner check without adopting a new IP as the issuer", () => {
    const dir = tempDir()
    const old = prepareA2aIdentity(dir, owner.address)!
    const offline = prepareHosting(dir, undefined, 47822, () => undefined)!
    const restart = () => prepareHosting(dir, undefined, 47822, () => client.address)!
    // A crash or an owner API timeout leaves the first upgrade check incomplete.
    const retry = restart()
    expect(retry.origin).toBe(offline.origin)
    expect(retry.upgrade).toBeDefined()
    const invite = { agentRef: "a/b", agentName: "A", tokenId: "old", audience: old.origin, revokedAt: null,
      createdAt: Date.now(), lastUsedAt: null, expiresAt: Date.now() + 60_000 }
    retry.upgrade!([invite, { ...invite, tokenId: "other", audience: "https://192.168.1.8:47822" }])
    const unambiguous = restart()
    expect(unambiguous.origin).toBe(offline.origin)
    unambiguous.upgrade!([invite])
    expect(restart().origin).toBe(old.origin)
  })
  test("a working stable share wins over an old IP when an interrupted upgrade resumes", () => {
    const dir = tempDir()
    const old = prepareA2aIdentity(dir, owner.address)!
    const offline = prepareHosting(dir, undefined, 47822, () => undefined)!
    const restart = () => prepareHosting(dir, undefined, 47822, () => client.address)!
    const invite = { agentRef: "a/b", agentName: "A", tokenId: "old", audience: old.origin, revokedAt: null,
      createdAt: Date.now(), lastUsedAt: null, expiresAt: Date.now() + 60_000 }
    restart().upgrade!([invite, { ...invite, tokenId: "new", audience: offline.origin }])
    const current = restart()
    expect(current.origin).toBe(offline.origin)
    expect(current.upgrade).toBeUndefined()
  })
  test("pre-upgrade numeric audiences survive while a matching invitation is live", () => {
    const dir = tempDir()
    const old = prepareA2aIdentity(dir, owner.address)!
    const first = prepareHosting(dir, undefined, 47822, () => owner.address)!
    const restart = () => prepareHosting(dir, undefined, 47822, () => client.address)!
    expect(first.origin).toBe(old.origin)
    const invite = { agentRef: "a/b", agentName: "A", tokenId: "test", audience: old.origin, revokedAt: null,
      createdAt: Date.now(), lastUsedAt: null, expiresAt: Date.now() + 60_000 }
    first.upgrade!([invite])
    const moved = restart()
    expect(moved.origin).toBe(old.origin)
    expect(moved.liveOrigin!()).toBe("https://192.168.1.24:47822")
    moved.upgrade!([{ ...invite, revokedAt: Date.now() }, { ...invite, expiresAt: Date.now() - 1 }])
    expect(restart().origin).toBe("https://" + a2aLanName(old.pin) + ":47822")
  })
})
