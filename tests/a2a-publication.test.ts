import { expect, test } from "bun:test"
import { execFileSync } from "node:child_process"
import { X509Certificate } from "node:crypto"
import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs"
import { createServer } from "node:https"
import { createServer as createNetServer } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import * as ipc from "../src/shared/ipc.ts"
import { pinnedFetch, prepareA2aIdentity, readConnection, resolveA2aPort } from "../src/main/a2a-connection.ts"

test("only the main Flybots window can publish an Agent or import an A2A connection", () => {
  expect(ipc.CHANNEL_SURFACES[ipc.CHANNELS.a2aPublish]).toEqual(["main"])
  expect(ipc.CHANNEL_SURFACES[ipc.CHANNELS.a2aImport]).toEqual(["main"])
})

test("a mismatched TLS fingerprint cannot send the HTTP bearer", async () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "fb-tls-"))
  const cert = join(directory, "cert.pem")
  const key = join(directory, "key.pem")
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=Flybots", "-out", cert, "-keyout", key], { stdio: "ignore" })
  const certificate = readFileSync(cert)
  let calls = 0
  const server = createServer({ cert: certificate, key: readFileSync(key) }, (req, res) => {
    calls += 1
    res.end(req.headers.authorization === "Bearer example" ? "accepted" : "missing")
  })
  try {
    await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve) })
    const address = server.address()
    if (address === null || typeof address === "string") throw new Error("No TLS address")
    const url = `https://127.0.0.1:${address.port}`
    const init = { headers: { authorization: "Bearer example" }, signal: AbortSignal.timeout(2_000) }
    await expect(pinnedFetch("0".repeat(64))(url, init)).rejects.toThrow("certificate")
    expect(calls).toBe(0)
    const pin = new X509Certificate(certificate).fingerprint256.replaceAll(":", "").toLowerCase()
    expect(await (await pinnedFetch(pin)(url, init)).text()).toBe("accepted")
    expect(calls).toBe(1)
  } finally {
    await new Promise<void>(resolve => { server.close(() => resolve()) })
    rmSync(directory, { recursive: true, force: true })
  }
})

test("clipboard connections only accept HTTPS addresses and a full fingerprint", () => {
  const connection = { format: "flybots.a2a.v1", name: "Agent", key: `vlu_${"x".repeat(43)}`, pin: "0".repeat(64), agentUrl: "https://192.168.1.5:47822/a2a/agents/agent" }
  expect(readConnection(JSON.stringify(connection)).agentUrl).toBe(connection.agentUrl)
  expect(() => readConnection(JSON.stringify({ ...connection, agentUrl: "http://127.0.0.1:47822" }))).toThrow("Flybots A2A connection")
  expect(() => readConnection(JSON.stringify({ ...connection, pin: "" }))).toThrow("Flybots A2A connection")
})

test("resolveA2aPort uses the preferred port when free and falls back to a free port when occupied", async () => {
  const blocker = createNetServer()
  await new Promise<void>((resolve, reject) => { blocker.once("error", reject); blocker.listen(0, "0.0.0.0", resolve) })
  const addr = blocker.address()
  if (addr === null || typeof addr === "string") throw new Error("No address")
  const occupied = addr.port
  try {
    const fallback = await resolveA2aPort(occupied)
    expect(fallback).not.toBe(occupied)
    expect(fallback).toBeGreaterThan(0)
  } finally {
    await new Promise<void>(resolve => { blocker.close(() => resolve()) })
  }
  const available = await resolveA2aPort(occupied)
  expect(available).toBe(occupied)
})

test("prepareA2aIdentity uses the given port instead of hardcoding 47822", () => {
  const directory = mkdtempSync(join(realpathSync(tmpdir()), "fb-a2a-id-"))
  try {
    const identity = prepareA2aIdentity(directory, "192.168.1.50", 51234)
    expect(identity?.origin).toBe("https://192.168.1.50:51234")
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
