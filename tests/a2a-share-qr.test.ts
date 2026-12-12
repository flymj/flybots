// Desktop Share QR (Task 5): the MAIN process encodes the exact `flybots.a2a.v1` connection string into
// pixels; the renderer only paints them. The key, pin and connection string never cross into the renderer.
import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import jsQR from "jsqr"
import { chromium } from "playwright-core"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { AgentBackend } from "../vendor/voxloom-agent-client/src/index.ts"
import { readConnection } from "../src/main/a2a-connection.ts"
import { A2aTransferService, shareQrPixels } from "../src/main/a2a-transfer.ts"
import { BackendRegistry } from "../src/main/backends.ts"
// @ts-expect-error The Node test project has no JSX option; Bun renders this component and the renderer project checks it.
import { A2aShareDialog, type A2aShareMetadata } from "../src/renderer/components/A2aShareDialog.tsx"
import * as shareQrState from "../src/renderer/state/a2a-share-qr.ts"
import { paintShareQr } from "../src/renderer/state/a2a-share-qr.ts"
import { FakeBackend, FakeBot } from "./fakes.ts"

const KEY = `vlu_${"S".repeat(43)}`
const PIN = "cd".repeat(32)
const ORIGIN = "https://192.168.1.20:47822"
const CONNECTION = { format: "flybots.a2a.v1", name: "Helper", agentUrl: `${ORIGIN}/a2a/agents/a`, key: KEY, pin: PIN }
const PAYLOAD = JSON.stringify(CONNECTION, null, 2)

const shareView = (over: Partial<A2aShareMetadata> = {}): A2aShareMetadata => ({
  status: "ready",
  handle: "h".repeat(32),
  agentName: "Helper",
  automatic: false,
  online: true,
  revision: 1,
  pinFingerprint: "cdcd:cdcd:cdcd:cdcd",
  expiresAt: Date.now() + 86_400_000,
  qrPixels: shareQrPixels(PAYLOAD)!,
  ...over,
})

const decode = (pixels: { size: number; data: Uint8ClampedArray }): string | null =>
  jsQR(pixels.data, pixels.size, pixels.size)?.data ?? null

test("main-process shareQrPixels encodes the connection so jsQR decodes the exact same bytes", () => {
  const pixels = shareQrPixels(PAYLOAD)
  expect(pixels).not.toBeNull()
  expect(decode(pixels!)).toBe(PAYLOAD)
})

test("shareQrPixels refuses an empty payload instead of producing an empty image", () => {
  expect(shareQrPixels("")).toBeNull()
  expect(shareQrPixels("   ")).toBeNull()
})

test("the renderer QR module only paints: it exports no encoder and its inputs/outputs carry no connection string", () => {
  expect(Object.keys(shareQrState).sort()).toEqual(["paintShareQr"])
  const pixels = shareQrPixels(PAYLOAD)!
  // The paint input is pixels only: exactly { size, data }, an RGBA byte matrix of size*size pixels.
  expect(Object.keys(pixels).sort()).toEqual(["data", "size"])
  expect(pixels.data).toBeInstanceOf(Uint8ClampedArray)
  expect(pixels.data.length).toBe(pixels.size * pixels.size * 4)
  const painted: Array<{ width: number; height: number; data: Uint8ClampedArray }> = []
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: (image: { width: number; height: number; data: Uint8ClampedArray }) => { painted.push(image) },
    }),
  }
  expect(paintShareQr(canvas, pixels)).toBe(true)
  expect(canvas.width).toBe(pixels.size)
  expect(canvas.height).toBe(pixels.size)
  expect(painted).toHaveLength(1)
  expect(Object.keys(painted[0]!).sort()).toEqual(["data", "height", "width"])
  expect(painted[0]!.data).toBeInstanceOf(Uint8ClampedArray)
  expect(painted[0]!.data.length).toBe(pixels.size * pixels.size * 4)
  expect(jsQR(painted[0]!.data, painted[0]!.width, painted[0]!.height)?.data).toBe(PAYLOAD)
})

test("paintShareQr reports failure when the canvas has no 2d context instead of silently doing nothing", () => {
  const pixels = shareQrPixels(PAYLOAD)!
  const canvas = { width: 0, height: 0, getContext: () => null }
  expect(paintShareQr(canvas, pixels)).toBe(false)
  expect(canvas.width).toBe(0)
  expect(canvas.height).toBe(0)
})

test("paintShareQr refuses pixels whose data length does not match size instead of throwing RangeError", () => {
  const painted: unknown[] = []
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({
      createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: (image: unknown) => { painted.push(image) },
    }),
  }
  expect(paintShareQr(canvas, { size: 8, data: new Uint8ClampedArray(8 * 8 * 4 - 4) })).toBe(false)
  expect(paintShareQr(canvas, { size: 8, data: new Uint8ClampedArray(8 * 8 * 4 + 4) })).toBe(false)
  expect(painted).toHaveLength(0)
  expect(canvas.width).toBe(0)
  expect(canvas.height).toBe(0)
})

function makeShare(options: { liveOrigin?: () => string | null; onChoose?: () => void; inviteOrigin?: string; invitePin?: string; stopOnConfirm?: boolean } = {}) {
  const fake = new FakeBackend()
  fake.metaValue = { ...fake.metaValue, capabilities: { ...fake.metaValue.capabilities, a2aSharing: true, a2aInvites: true } }
  const backend = fake as unknown as AgentBackend
  backend.agents = async () => [{
    ref: "o/a", ownerAccountId: "o", agentId: "a", revision: 3, name: "Helper",
    access: "a2a", serviceProfile: "local", kind: "local", enabled: true, callable: { submitTask: true, getTask: true, update: true },
  }]
  let invites = 0
  let issuing = 0
  let now = Date.now()
  backend.revokeA2aInvite = async (tokenId) => ({ tokenId, revoked: true })
  backend.createA2aInvite = async () => {
    invites++
    expect(issuing).toBe(invites)
    return { tokenId: "inv-" + invites, address: `${options.inviteOrigin ?? ORIGIN}/a2a/agents/a`, key: KEY, certPin: options.invitePin ?? PIN, expiresAt: now + 86_400_000 }
  }
  const copied: string[] = []
  const saved: string[] = []
  let stopped = false
  const transfer = new A2aTransferService({
    registry: new BackendRegistry([new FakeBot("voxloom", backend)]),
    sidecar: { view: { state: "running" }, hasChild: true, origin: "http://127.0.0.1:4000", dataDir: undefined } as never,
    keys: { current: () => ({ account: { accountId: "o" } }) } as never,
    bots: {} as never,
    clipboard: { readText: async () => "" },
    getSharing: () => stopped ? undefined : ({
      origin: ORIGIN, pin: PIN, confirm: async () => { stopped = !!options.stopOnConfirm; return true }, copy: async (text) => { copied.push(text) },
      onIssuing: () => { issuing++ },
      ...(options.liveOrigin ? { liveOrigin: options.liveOrigin } : {}),
    }),
    files: {
      chooseSavePath: async () => { options.onChoose?.(); return { path: "Helper.a2a.json", exists: false } },
      chooseOpenPath: async () => null, read: () => { throw new Error("unexpected read") },
      write: (_path, bytes) => { saved.push(Buffer.from(bytes).toString("utf8").trimEnd()) },
    },
    clock: { now: () => now, setTimeout: () => 0, clearTimeout: () => {} },
  })
  return { transfer, copied, saved, invites: () => invites, issuing: () => issuing, expire: () => { now += 600_000 } }
}

test("startShare returns main-encoded qrPixels (no string payload) that decode to the copied connection", async () => {
  const { transfer, copied } = makeShare()
  try {
    const share = await transfer.startShare({ ownerAccountId: "o", agentId: "a" })
    if (share.status !== "ready") throw new Error("expected ready")
    await transfer.copyShare(share.handle)
    expect(copied).toHaveLength(1)
    // The whole outcome the renderer receives holds no key, pin or connection string — only pixels.
    expect(JSON.stringify(share)).not.toContain(KEY)
    expect(JSON.stringify(share)).not.toContain(PIN)
    expect(JSON.stringify(share)).not.toContain("flybots.a2a.v1")
    expect(share).not.toHaveProperty("qrPayload")
    expect(share.qrPixels).toBeDefined()
    expect(decode(share.qrPixels!)).toBe(copied[0]!)
    expect(readConnection(decode(share.qrPixels!)!).key).toBe(KEY)
  } finally {
    transfer.dispose()
  }
})

test("a live share follows the current IP through offline recovery, copy and native save without issuing another key", async () => {
  let live: string | null = "https://10.0.0.1:47822"
  const { transfer, copied, saved, invites } = makeShare({
    liveOrigin: () => live, onChoose: () => { live = "https://10.0.0.4:47822" },
  })
  const share = await transfer.startShare({ ownerAccountId: "o", agentId: "a" })
  if (share.status !== "ready") throw new Error("expected ready")
  const { handle } = share
  const expected = () => JSON.stringify({ ...CONNECTION, agentUrl: `${live}/a2a/agents/a` }, null, 2)
  expect(share.automatic).toBe(true)
  expect(decode(share.qrPixels!)).toBe(expected())
  expect(transfer.refreshShare(handle, share.revision)).toBeNull()
  live = "https://10.0.0.2:47822"
  await transfer.copyShare(handle)
  const moved = transfer.refreshShare(handle, share.revision)!
  expect(Object.keys(moved).sort()).toEqual(["online", "qrPixels", "revision"])
  expect(decode(moved.qrPixels!)).toBe(expected())
  expect(copied).toEqual([expected()])
  expect(transfer.refreshShare(handle, moved.revision)).toBeNull()
  live = null
  const offline = transfer.refreshShare(handle, moved.revision)!
  expect(offline).toEqual({ revision: moved.revision + 1, online: false })
  await expect(transfer.copyShare(handle)).rejects.toThrow("offline")
  await expect(transfer.saveShareFile(handle)).rejects.toThrow("offline")
  expect(copied).toHaveLength(1)
  expect(saved).toHaveLength(0)
  live = "https://10.0.0.3:47822"
  const back = transfer.refreshShare(handle, offline.revision)!
  expect(decode(back.qrPixels!)).toBe(expected())
  await transfer.saveShareFile(handle)
  expect(live).toBe("https://10.0.0.4:47822")
  expect(saved).toEqual([expected()])
  expect(decode(transfer.refreshShare(handle, back.revision)!.qrPixels!)).toBe(saved[0]!)
  expect(invites()).toBe(1)
  transfer.cancelShare(handle)
  expect(() => transfer.refreshShare(handle, back.revision)).toThrow("expired or closed")
})

test("revoking an invitation invalidates only its open QR and pending exports", async () => {
  const { transfer } = makeShare()
  try {
    const a = await transfer.startShare({ ownerAccountId: "o", agentId: "a" })
    const b = await transfer.startShare({ ownerAccountId: "o", agentId: "a" })
    if (a.status !== "ready" || b.status !== "ready") throw new Error("expected ready")
    await transfer.revokeInvite("voxloom", a.tokenId!)
    expect(() => transfer.refreshShare(a.handle, a.revision)).toThrow()
    await expect(transfer.copyShare(a.handle)).rejects.toThrow()
    expect(transfer.refreshShare(b.handle, b.revision)).toBeNull()
  } finally { transfer.dispose() }
})

test("a pending save cannot outlive its handle, even before the expiry timer runs", async () => {
  const session = makeShare({ onChoose: () => session.expire() })
  const share = await session.transfer.startShare({ ownerAccountId: "o", agentId: "a" })
  if (share.status !== "ready") throw new Error("expected ready")
  await expect(session.transfer.saveShareFile(share.handle)).rejects.toThrow("expired or closed")
  expect(session.saved).toHaveLength(0)
  expect(session.transfer.shareHandles).toBe(0)
})

test("shutdown during native confirmation blocks issuance before the engine receives the request", async () => {
  const { transfer, invites, issuing } = makeShare({ stopOnConfirm: true })
  await expect(transfer.startShare({ ownerAccountId: "o", agentId: "a" })).rejects.toThrow("changed during confirmation")
  expect(invites()).toBe(0)
  expect(issuing()).toBe(0)
  expect(transfer.shareHandles).toBe(0)
})

test("the issuer must match the configured listener and only its advertised IPv4 may change", async () => {
  const agent = { ownerAccountId: "o", agentId: "a" }
  for (const mismatch of [{ inviteOrigin: "https://10.1.2.3:47822" }, { invitePin: "00".repeat(32) }]) {
    const { transfer } = makeShare({ ...mismatch, liveOrigin: () => "https://10.1.2.3:47822" })
    await expect(transfer.startShare(agent)).rejects.toThrow("does not match")
    expect(transfer.shareHandles).toBe(0)
  }
  let live: string | null = null
  const { transfer, copied } = makeShare({ liveOrigin: () => live })
  const share = await transfer.startShare(agent)
  if (share.status !== "ready") throw new Error("expected ready")
  expect(share.online).toBe(false)
  expect(share.qrPixels).toBeUndefined()
  for (live of ["https://10.1.2.3:4433", "http://10.1.2.3:47822", "https://10.1.2.3:47822/path", "https://name:47822",
    "https://user@10.1.2.3:47822", "https://127.0.0.1:47822", "https://169.254.0.4:47822", "https://224.0.0.1:47822", "bad"]) {
    await expect(transfer.copyShare(share.handle)).rejects.toThrow("offline")
    expect(transfer.refreshShare(share.handle, share.revision)).toBeNull()
  }
  expect(copied).toHaveLength(0)
})

test("the Share dialog renders a QR canvas beside Copy connection and never prints the key or pin as text", () => {
  const html = renderToStaticMarkup(createElement(A2aShareDialog, { share: shareView(), onClose: () => undefined }))
  expect(html).toContain("复制连接")
  expect(html).toContain("<canvas")
  expect(html).not.toContain(KEY)
  expect(html).not.toContain(PIN)
  expect(html).not.toContain("flybots.a2a.v1")
})

test("sharing explains LAN refresh, cross-network pairing and authorization without exposing the invite id", () => {
  const share = shareView({ automatic: true, tokenId: "private-token-id" })
  const html = renderToStaticMarkup(createElement(A2aShareDialog, { share, onClose: () => undefined, onOpenContacts: () => undefined }))
  expect(html).toContain("局域网直连 · 地址自动更新")
  expect(html).toContain("前往联系人授权")
  expect(html).toContain("放大二维码")
  expect(html).toContain("持有者可调用")
  expect(html).toContain("授权备注")
  expect(html).toContain(share.pinFingerprint)
  expect(html).not.toContain("private-token-id")
  expect(html).not.toContain(ORIGIN)
})

test("missing qrPixels shows an actionable hint instead of an empty canvas", () => {
  const { qrPixels: _omitted, ...withoutPixels } = shareView()
  const html = renderToStaticMarkup(createElement(A2aShareDialog, { share: withoutPixels, onClose: () => undefined }))
  expect(html).not.toContain("<canvas")
  expect(html).toContain("复制连接")
  expect(html).toContain("二维码暂时无法显示")
  expect(html).toContain("保存 .a2a.json 文件")
})

test("the offline share dialog never paints stale pixels or offers to export them", () => {
  const share = shareView({ automatic: true, online: false })
  const html = renderToStaticMarkup(createElement(A2aShareDialog, { share, onClose: () => undefined }))
  expect(html).not.toContain("<canvas")
  expect(html).toContain("当前设备离线")
  const disabled = html.match(/<button[^>]*disabled[^>]*>.*?<\/button>/gu) ?? []
  expect(disabled.some(button => button.includes("复制连接"))).toBe(true)
  expect(disabled.some(button => button.includes("保存 .a2a.json 文件"))).toBe(true)
})

// The paint happens in an effect, so the fallback on a paint failure is checked in a real browser (skipped without Chrome).
const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)

async function withSharePage(mode: "ok" | "null-context" | "bad-pixels" | "live", scenario: (page: import("playwright-core").Page, errors: string[]) => Promise<void>) {
  const result = await Bun.build({
    entrypoints: [import.meta.path],
    plugins: [{ name: "a2a-share-test-app", setup(build) {
      build.onLoad({ filter: /a2a-share-qr\.test\.ts$/ }, () => ({ loader: "tsx", contents: `
        import { createRoot } from "react-dom/client"
        import { A2aShareDialog } from "../src/renderer/components/A2aShareDialog.tsx"
        const mode = ${JSON.stringify(mode)}
        if (mode === "null-context") HTMLCanvasElement.prototype.getContext = () => null
        const qrPixels = mode === "bad-pixels"
          ? { size: 8, data: new Uint8ClampedArray(16) }
          : { size: 4, data: new Uint8ClampedArray(4 * 4 * 4).fill(255) }
        const share = { status: "ready", handle: "h".repeat(32), agentName: "Helper", automatic: mode === "live",
          revision: 1, online: true, pinFingerprint: "cdcd:cdcd:cdcd:cdcd", expiresAt: Date.now() + 86400000, qrPixels }
        window.flybots = {
          async refreshA2aShare(handle, revision) {
            if (mode !== "live") return { ok: true, value: null }
            if (revision === 1) return { ok: true, value: { online: false, revision: 2 } }
            if (revision === 2) return { ok: true, value: { online: true, revision: 3, qrPixels: { size: 8, data: new Uint8ClampedArray(8 * 8 * 4) } } }
            return { ok: false, error: { code: "not_found", message: "Share the Agent again." } }
          },
        }
        createRoot(document.getElementById("root")).render(<A2aShareDialog share={share} onClose={() => undefined} />)
      ` }))
    } }],
  })
  const output = result.outputs[0]
  if (output === undefined) throw new Error("Could not bundle the share dialog test page")
  const script = await output.text()
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(2500)
    const errors: string[] = []
    page.on("pageerror", (error) => { errors.push(String(error)) })
    await page.route("http://localhost/**", (route) => route.request().url().endsWith("/app.js")
      ? route.fulfill({ contentType: "text/javascript", body: script })
      : route.fulfill({ contentType: "text/html", body: '<div id="root"></div><script type="module" src="/app.js"></script>' }))
    await page.goto("http://localhost/")
    await page.getByRole("button", { name: "复制连接" }).waitFor()
    await scenario(page, errors)
  } finally {
    await browser.close()
  }
}

const browserTest = existsSync(executablePath) ? test : test.skip

browserTest("an open share hides stale pixels, resumes with the new QR, then blocks export on expiry", async () => {
  await withSharePage("live", async (page, errors) => {
    page.setDefaultTimeout(4500)
    const copy = page.getByRole("button", { name: "复制连接" })
    const save = page.getByRole("button", { name: "保存 .a2a.json 文件…" })
    await page.locator("canvas[width='4']").waitFor()
    await page.getByText("当前设备离线。").waitFor()
    expect(await page.locator("canvas").count()).toBe(0)
    expect(await copy.isDisabled()).toBe(true)
    expect(await save.isDisabled()).toBe(true)
    await page.locator("canvas[width='8']").waitFor()
    expect(await copy.isEnabled()).toBe(true)
    expect(await save.isEnabled()).toBe(true)
    await page.getByText("Share the Agent again.").waitFor()
    expect(await page.locator("canvas").count()).toBe(0)
    expect(await copy.isDisabled()).toBe(true)
    expect(await save.isDisabled()).toBe(true)
    expect(errors).toEqual([])
  })
}, 20000)

browserTest("a canvas without a 2d context falls back to the Copy/Save hint instead of an empty canvas", async () => {
  await withSharePage("null-context", async (page, errors) => {
    await page.getByText("二维码暂时无法显示。").waitFor()
    expect(await page.locator("canvas").count()).toBe(0)
    await page.getByRole("button", { name: "保存 .a2a.json 文件…" }).waitFor()
    expect(errors).toEqual([])
  })
}, 20000)

browserTest("pixels whose data length does not match size fall back to the hint without crashing the dialog", async () => {
  await withSharePage("bad-pixels", async (page, errors) => {
    await page.getByText("二维码暂时无法显示。").waitFor()
    expect(await page.locator("canvas").count()).toBe(0)
    await page.getByRole("button", { name: "复制连接" }).waitFor()
    expect(errors).toEqual([])
  })
}, 20000)

browserTest("paintable pixels still draw the QR canvas with no fallback hint", async () => {
  await withSharePage("ok", async (page, errors) => {
    const canvas = page.locator("canvas")
    await canvas.waitFor()
    expect(await canvas.getAttribute("width")).toBe("4")
    expect(await canvas.getAttribute("height")).toBe("4")
    expect(await page.getByText("二维码暂时无法显示").count()).toBe(0)
    expect(errors).toEqual([])
  })
}, 20000)
