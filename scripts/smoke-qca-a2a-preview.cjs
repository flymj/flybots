// Run with electron scripts/smoke-qca-a2a-preview.cjs
const { app, BrowserWindow, protocol } = require("electron")
const { execFileSync } = require("node:child_process")
const assert = require("node:assert/strict")
const scheme = "flybots-blob"
protocol.registerSchemesAsPrivileged([{ scheme, privileges: { secure: true } }])
app.whenReady().then(async () => {
  const code = execFileSync("bun", ["build", "src/main/blob-handles.ts", "--target=node", "--format=cjs"], { encoding: "utf8" })
  const mod = { exports: {} }
  new Function("module", "require", code)(mod, require)
  const { BlobHandles, serveBlob } = mod.exports
  const handles = new BlobHandles()
  protocol.handle(scheme, request => serveBlob(request, { handles }))
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false } })
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64")
  const handle = handles.mintBytes(win, "test", bytes)
  await win.loadURL(`${scheme}://${handle}`)
  assert.match(win.getTitle(), /1\s*×\s*1/)
  console.log("A2A preview decoded in Electron")
  app.exit(0)
}).catch(error => { console.error(error); app.exit(1) })
