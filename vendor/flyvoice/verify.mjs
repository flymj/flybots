// Included in each checked-in snapshot. Verification runs entirely offline.
import { createHash } from "node:crypto"
import { readFileSync, readdirSync } from "node:fs"
import { join, resolve, dirname } from "node:path"
import { fileURLToPath } from "node:url"

export const worklets = {
  "vibe-coding": "aerie-desktop/webview/public/realtime-voice-capture.js",
  "flybots": "src/renderer/voice-capture.js",
}
export function sourceFiles(root) {
  const files = ["Package.swift", "verify.mjs"]
  for (const folder of ["Sources", "Tests", "typescript"]) {
    for (const file of readdirSync(join(root, folder), { recursive: true })) {
      if (/\.(swift|ts|js)$/.test(file)) files.push(folder + "/" + file.replaceAll("\\", "/"))
    }
  }
  return files.sort()
}
export function digests(root) {
  return Object.fromEntries(sourceFiles(root).map(file => [
    file, createHash("sha256").update(readFileSync(join(root, file))).digest("hex"),
  ]))
}
export function verify(root) {
  const app = resolve(root, "../..")
  const manifest = JSON.parse(readFileSync(join(root, "manifest.json"), "utf8"))
  const name = JSON.parse(readFileSync(join(app, "package.json"), "utf8")).name
  if (!Object.hasOwn(worklets, name) || !/^[a-f0-9]{40}$/.test(manifest.revision)) throw Error("Expected a pinned FlyVoice snapshot")
  const current = digests(root)
  for (const file of new Set([...Object.keys(manifest.files), ...Object.keys(current)])) {
    if (current[file] !== manifest.files[file]) throw Error("FlyVoice source changed: " + file)
  }
  const capture = readFileSync(join(root, "typescript/ui/voice-capture.js"))
  if (!capture.equals(readFileSync(join(app, worklets[name])))) throw Error("FlyVoice worklet is out of sync")
  return manifest.revision
}
const self = fileURLToPath(import.meta.url)
if (process.argv[1] && resolve(process.argv[1]) === self) console.log("FlyVoice verified at " + verify(dirname(self)))
