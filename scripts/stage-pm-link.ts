// Only the reviewed, checked-in SDK is an input. This build never reads a sibling checkout.
import { createHash } from "node:crypto"
import { chmodSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { verifyPmHelper } from "../src/main/pm-link.ts"

const root = join(import.meta.dir, "..")
const sdk = join(root, "vendor", "pm-link")
const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex")

export function checkPmSdk(directory = sdk): void {
  const manifest = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"))
  if (manifest.protocol !== "fly.pm.v1") throw new Error("Unsupported Agent links SDK")
  for (const name of ["helper.mjs", "desktop.ts", "contracts.ts", "Panel.tsx", "Panel.css", "THIRD_PARTY.txt"]) {
    const path = join(directory, name)
    if (!lstatSync(path).isFile() || manifest.sha256?.[name] !== digest(path)) throw new Error(`Agent links SDK mismatch: ${name}`)
  }
}

export function stagePmLink(prepare?: (path: string) => void): void {
  checkPmSdk()
  const directory = join(root, ".package")
  mkdirSync(directory, { recursive: true })
  const path = join(directory, "pm-link")
  const cross = process.platform !== "darwin" || process.arch !== "arm64"
  const result = Bun.spawnSync([process.execPath, "build", "--compile", ...(cross ? ["--target=bun-darwin-arm64"] : []),
    join(sdk, "helper.mjs"), "--outfile", path], { cwd: directory, stdout: "inherit", stderr: "inherit" })
  if (result.exitCode !== 0) throw new Error("Agent links helper build failed")
  chmodSync(path, 0o755)
  prepare?.(path)
  const manifest = { version: 1, size: lstatSync(path).size, sha256: digest(path) }
  writeFileSync(join(directory, "pm-link.json"), JSON.stringify(manifest) + "\n")
  verifyPmHelper(directory)
}

if (import.meta.main) stagePmLink()
