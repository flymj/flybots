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
  host: "192.168.1.20:47822",
  origin: ORIGIN,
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

test("startShare returns main-encoded qrPixels (no string payload) that decode to the copied connection", async () => {
  const fake = new FakeBackend()
  fake.metaValue = { ...fake.metaValue, capabilities: { ...fake.metaValue.capabilities, a2aSharing: true } }
  const backend = fake as unknown as AgentBackend
  backend.agents = async () => [{
    ref: "o/a", ownerAccountId: "o", agentId: "a", revision: 3, name: "Helper",
    access: "a2a", serviceProfile: "local", kind: "local", enabled: true, callable: { submitTask: true, getTask: true, update: true },
  }]
  backend.createA2aInvite = async () => ({ address: `${ORIGIN}/a2a/agents/a`, key: KEY, expiresAt: Date.now() + 86_400_000 })
  const copied: string[] = []
  const transfer = new A2aTransferService({
    registry: new BackendRegistry([new FakeBot("voxloom", backend)]),
    sidecar: { view: { state: "running" }, hasChild: true, origin: "http://127.0.0.1:4000", dataDir: undefined } as never,
    keys: { current: () => ({ account: { accountId: "o" } }) } as never,
    bots: {} as never,
    clipboard: { readText: async () => "" },
    getSharing: () => ({ origin: ORIGIN, pin: PIN, confirm: async () => true, copy: async (text) => { copied.push(text) } }),
    newHandle: () => "h".repeat(32),
  })
  try {
    const share = await transfer.startShare({ ownerAccountId: "o", agentId: "a" })
    if (share.status !== "ready") throw new Error("expected ready")
    await transfer.copyShare(share.handle)
    expect(copied).toHaveLength(1)
    // The whole outcome the renderer receives holds no key, pin or connection string — only pixels.
    expect(JSON.stringify(share)).not.toContain(KEY)
    expect(JSON.stringify(share)).not.toContain(PIN)
    expect(JSON.stringify(share)).not.toContain("flybots.a2a.v1")
    expect((share as Record<string, unknown>).qrPayload).toBeUndefined()
    expect(share.qrPixels).toBeDefined()
    expect(decode(share.qrPixels!)).toBe(copied[0]!)
    expect(readConnection(decode(share.qrPixels!)!).key).toBe(KEY)
  } finally {
    transfer.dispose()
  }
})

test("the Share dialog renders a QR canvas beside Copy connection and never prints the key or pin as text", () => {
  const html = renderToStaticMarkup(createElement(A2aShareDialog, { share: shareView(), onClose: () => undefined }))
  expect(html).toContain("Copy connection")
  expect(html).toContain("<canvas")
  expect(html).not.toContain(KEY)
  expect(html).not.toContain(PIN)
  expect(html).not.toContain("flybots.a2a.v1")
})

test("missing qrPixels shows an actionable hint instead of an empty canvas", () => {
  const { qrPixels: _omitted, ...withoutPixels } = shareView()
  const html = renderToStaticMarkup(createElement(A2aShareDialog, { share: withoutPixels, onClose: () => undefined }))
  expect(html).not.toContain("<canvas")
  expect(html).toContain("Copy connection")
  expect(html.toLowerCase()).toContain("qr")
  expect(html).toContain("Save .a2a.json file")
})

// The paint happens in an effect, so the fallback on a paint failure is checked in a real browser (skipped without Chrome).
const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)

async function withSharePage(mode: "ok" | "null-context" | "bad-pixels", scenario: (page: import("playwright-core").Page, errors: string[]) => Promise<void>) {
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
        const share = { status: "ready", handle: "h".repeat(32), agentName: "Helper", host: "192.168.1.20:47822",
          origin: "https://192.168.1.20:47822", pinFingerprint: "cdcd:cdcd:cdcd:cdcd", expiresAt: Date.now() + 86400000, qrPixels }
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
    await page.getByRole("button", { name: "Copy connection" }).waitFor()
    await scenario(page, errors)
  } finally {
    await browser.close()
  }
}

const browserTest = existsSync(executablePath) ? test : test.skip

browserTest("a canvas without a 2d context falls back to the Copy/Save hint instead of an empty canvas", async () => {
  await withSharePage("null-context", async (page, errors) => {
    await page.getByText("The QR code is not available for this connection.").waitFor()
    expect(await page.locator("canvas").count()).toBe(0)
    await page.getByRole("button", { name: "Save .a2a.json file…" }).waitFor()
    expect(errors).toEqual([])
  })
}, 20000)

browserTest("pixels whose data length does not match size fall back to the hint without crashing the dialog", async () => {
  await withSharePage("bad-pixels", async (page, errors) => {
    await page.getByText("The QR code is not available for this connection.").waitFor()
    expect(await page.locator("canvas").count()).toBe(0)
    await page.getByRole("button", { name: "Copy connection" }).waitFor()
    expect(errors).toEqual([])
  })
}, 20000)

browserTest("paintable pixels still draw the QR canvas with no fallback hint", async () => {
  await withSharePage("ok", async (page, errors) => {
    const canvas = page.locator("canvas")
    await canvas.waitFor()
    expect(await canvas.getAttribute("width")).toBe("4")
    expect(await canvas.getAttribute("height")).toBe("4")
    expect(await page.getByText("The QR code is not available").count()).toBe(0)
    expect(errors).toEqual([])
  })
}, 20000)