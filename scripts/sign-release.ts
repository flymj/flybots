import { createPublicKey, generateKeyPairSync, sign } from "node:crypto"
import { mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { parseReleaseManifest } from "../src/main/release-updates.ts"

const keyPath = process.env.FLYBOTS_SIGNING_KEY_PATH || ".release-keys/updates.pem"
const publicPath = "assets/update-public.pem"
const path = process.argv[2]
if (path === "--init") {
  mkdirSync(".release-keys", { recursive: true, mode: 0o700 })
  const pair = generateKeyPairSync("ed25519")
  writeFileSync(keyPath, pair.privateKey.export({ format: "pem", type: "pkcs8" }), { flag: "wx", mode: 0o600 })
  writeFileSync(publicPath, pair.publicKey.export({ format: "pem", type: "spki" }), { flag: "wx" })
} else {
  if (!path) throw new Error("Usage: bun scripts/sign-release.ts releases.json")
  const key = readFileSync(keyPath)
  if (!createPublicKey(key).equals(createPublicKey(readFileSync(publicPath)))) throw new Error("Wrong release key")
  const text = readFileSync(path, "utf8")
  parseReleaseManifest(text)
  const manifest = JSON.parse(text)
  delete manifest.signature
  manifest.signature = sign(null, Buffer.from(JSON.stringify(manifest)), key).toString("base64")
  writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n")
}
