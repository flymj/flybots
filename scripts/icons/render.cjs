// Refresh the embedded app artwork after editing Flybots*.svg. Only this step needs
// sharp 0.34.5. Install it outside the project and put its node_modules on NODE_PATH.
// This checkout keeps the Fly Family Icons v1 tray masks in scripts/icon-data.ts: regenerate only
// the APP_ICON_PNG / MAC_SMALL sections from this output (the tray/iOS sections here are not committed).
// node scripts/icons/render.cjs > scripts/icon-data.tmp   (then splice APP_ICON_PNG + MAC_SMALL)
// bun scripts/make-tray-icons.ts
const { readFileSync } = require("node:fs")
const { join } = require("node:path")
const sharp = require("sharp")

const source = (size) => readFileSync(join(__dirname, size <= 32 ? `Flybots-${size}.svg` : "Flybots.svg"), "utf8")
const render = (svg, size) => sharp(Buffer.from(svg), { density: size <= 32 ? 576 : 144 }).resize(size, size)
const encoded = (bytes) => bytes.toString("base64")
const tile = /<path fill="(#[0-9A-F]{6})" d="[^"]+"\s*\/>/

// macOS reads the small 1x slots as planar ARGB, not PNG. Literal blocks of
// 128 samples keep the ICNS encoding portable without depending on iconutil.
async function smallMacIcon(bytes) {
  const rgba = await sharp(bytes).ensureAlpha().raw().toBuffer()
  const parts = [Buffer.from("ARGB")]
  for (const channel of [3, 0, 1, 2]) {
    for (let first = 0; first < rgba.length; first += 128 * 4) {
      const run = Buffer.alloc(129)
      run[0] = 127
      for (let i = 0; i < 128; i++) {
        const pixel = first + 4 * i
        const alpha = rgba[pixel + 3]
        run[i + 1] = channel === 3 ? alpha : Math.round(rgba[pixel + channel] * alpha / 255)
      }
      parts.push(run)
    }
  }
  return Buffer.concat(parts)
}

async function main() {
  const app = {}
  const mac = {}
  const tray = {}
  for (const size of [16, 32, 48, 64, 128, 256, 512, 1024]) {
    const svg = source(size)
    const png = await render(svg, size).png().toBuffer()
    app[size] = encoded(png)
    if (size <= 32) {
      mac[size === 16 ? "ic04" : "ic05"] = encoded(await smallMacIcon(png))
      mac[size === 16 ? "ic11" : "ic12"] = encoded(await render(svg, 2 * size).png().toBuffer())
      // Remove the tile and enlarge the silhouette to fill the menu bar slot.
      const box = size === 16 ? "1 1 14 14" : "30 32 192 192"
      const glyph = svg.replace(tile, "").replace(/viewBox="[^"]+"/, `viewBox="${box}"`)
      tray[size] = encoded(await render(glyph, size).extractChannel("alpha").raw().toBuffer())
    }
  }

  // iOS masks the full square. Keep the splash artwork centered for aspect fill.
  const master = source(1024)
  const background = master.match(tile)[1]
  const square = master.replace(tile, "").replace(/viewBox="[^"]+"/, 'viewBox="25 25 206 206"')
  const ios = await render(square, 1024).flatten({ background }).png().toBuffer()
  const splash = await sharp({ create: { width: 2732, height: 2732, channels: 3, background: "white" } })
    .composite([{ input: Buffer.from(app[256], "base64"), gravity: "center" }]).removeAlpha().png().toBuffer()

  console.log("// Generated from the Fly Family 02 SVG masters by scripts/icons/render.cjs.")
  console.log("export const APP_ICON_PNG: Record<number, string> =", JSON.stringify(app, null, 2))
  console.log("export const MAC_SMALL =", JSON.stringify(mac, null, 2))
  console.log("export const TRAY_ALPHA: Record<number, string> =", JSON.stringify(tray, null, 2))
  console.log("export const IOS_ICON_PNG =", JSON.stringify(encoded(ios)))
  console.log("export const IOS_SPLASH_PNG =", JSON.stringify(encoded(splash)))
}

main().catch((error) => { console.error(error); process.exitCode = 1 })
