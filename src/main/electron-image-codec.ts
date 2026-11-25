// The image codec of the desktop app (an Electron adapter; the logic that uses it is src/main/attachments.ts).
//
// `nativeImage` can decode, resize and encode PNG and JPEG, but it has NO WebP encoder (Electron 45: `toPNG`, `toJPEG`, `toBitmap`, `toDataURL` only), and the
// engine wants its inline thumbnails as WebP. Chromium itself encodes WebP (`OffscreenCanvas.convertToBlob({ type: "image/webp" })`), so a hidden window
// does the decode, scale and encode: the picture is opened by Chromium's own decoders INSIDE the renderer sandbox (not in the main process), the window has no
// preload, no Node, no network (its page is blank under a CSP that allows nothing) and it is created on demand and destroyed after a minute of rest.
// Calls run one at a time. A picture Chromium cannot decode gives null, never an exception.
import { BrowserWindow } from "electron"
import type { ImageCodec } from "./attachments.ts"

/** Pictures bigger than this are not handed to the page (the base64 would be bigger than the window should hold). */
const MAX_BYTES = 24 * 1024 * 1024
const IDLE_MS = 60_000
const CALL_MS = 30_000

// Runs in the hidden page. Decodes (honouring the Exif orientation), scales down (never up), draws and encodes; returns base64 and the new size, or null.
const SCRIPT = `(async (b64, mime, maxSide, quality, outType) => {
  try {
    const bin = atob(b64); const bytes = new Uint8Array(bin.length)
    for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i)
    const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }))
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale))
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext("2d")
    if (outType === "image/jpeg") { context.fillStyle = "#ffffff"; context.fillRect(0, 0, width, height) }
    context.drawImage(bitmap, 0, 0, width, height)
    bitmap.close()
    const out = await canvas.convertToBlob({ type: outType, quality })
    if (out.type !== outType) return null
    const result = new Uint8Array(await out.arrayBuffer())
    let text = ""
    for (let i = 0; i < result.length; i += 0x8000) text += String.fromCharCode.apply(null, result.subarray(i, i + 0x8000))
    return { b64: btoa(text), width, height }
  } catch (error) { return null }
})`

export function createElectronImageCodec(): ImageCodec & { dispose(): void } {
  let win: BrowserWindow | null = null
  let idle: ReturnType<typeof setTimeout> | undefined
  let queue: Promise<unknown> = Promise.resolve()

  const window = async (): Promise<BrowserWindow> => {
    if (win !== null && !win.isDestroyed()) return win
    const created = new BrowserWindow({ show: false, width: 64, height: 64, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, spellcheck: false, javascript: true, images: true } })
    created.webContents.on("will-navigate", (event) => event.preventDefault())
    created.webContents.setWindowOpenHandler(() => ({ action: "deny" }))
    created.on("closed", () => { if (win === created) win = null })
    await created.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent('<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src \'none\'"><title>image codec</title>')}`)
    win = created
    return created
  }

  const run = (bytes: Uint8Array, mime: string, maxSide: number, quality: number, outType: string): Promise<{ bytes: Uint8Array; width: number; height: number } | null> => {
    const job = queue.then(async () => {
      if (bytes.length === 0 || bytes.length > MAX_BYTES) return null
      clearTimeout(idle)
      try {
        const page = await window()
        const call = `${SCRIPT}(${JSON.stringify(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64"))}, ${JSON.stringify(mime)}, ${maxSide}, ${quality}, ${JSON.stringify(outType)})`
        const answer = await Promise.race([page.webContents.executeJavaScript(call) as Promise<{ b64: string; width: number; height: number } | null>, new Promise<null>((resolve) => setTimeout(() => resolve(null), CALL_MS))])
        if (answer === null || typeof answer.b64 !== "string") return null
        return { bytes: new Uint8Array(Buffer.from(answer.b64, "base64")), width: answer.width, height: answer.height }
      } catch { return null } finally {
        idle = setTimeout(() => { if (win !== null && !win.isDestroyed()) win.destroy(); win = null }, IDLE_MS)
        idle.unref?.()
      }
    })
    queue = job.catch(() => undefined)
    return job
  }

  const mimeOf = (bytes: Uint8Array): string => (bytes[0] === 0x89 ? "image/png" : bytes[0] === 0xff ? "image/jpeg" : bytes[0] === 0x47 ? "image/gif" : "image/webp")
  return {
    webp: (bytes, options) => run(bytes, mimeOf(bytes), options.maxSide, options.quality, "image/webp"),
    reencode: async (bytes, type) => (await run(bytes, type, 100_000, 0.95, type))?.bytes ?? null,
    dispose() { clearTimeout(idle); if (win !== null && !win.isDestroyed()) win.destroy(); win = null },
  }
}
