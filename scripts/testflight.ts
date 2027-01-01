// TestFlight pipeline for the Capacitor iOS host (ios/App). Reuses the repo
// toolchain: bun + cap (via scripts/mobile-build.ts) + xcodebuild + altool.
// No fastlane dependency. Stages run independently so a credential gap stops
// exactly where it bites instead of faking progress.
//
//   bun scripts/testflight.ts preflight            disk / toolchain / credentials report
//   bun scripts/testflight.ts asc                  read-only ASC app record + TestFlight builds query
//   bun scripts/testflight.ts archive [--no-sign]  mobile sync + Release archive
//   bun scripts/testflight.ts export               app-store-connect export of the newest archive
//   bun scripts/testflight.ts upload               altool upload of the exported .ipa
//   bun scripts/testflight.ts status               poll ASC build processing state
//   bun scripts/testflight.ts all                  preflight -> archive -> export -> upload -> status
//
// Configuration (env vars, or flybots/.testflight.env — never committed):
//   FLYBOTS_ASC_KEY_ID       App Store Connect API key id
//   FLYBOTS_ASC_ISSUER_ID    ASC issuer id
//   FLYBOTS_ASC_KEY_PATH     path to AuthKey_<id>.p8 (also found in ~/.appstoreconnect/private_keys)
//   FLYBOTS_TEAM_ID          Apple Developer team owning the App ID (paid team, e.g. 77893PT2RV)
//   FLYBOTS_IOS_BUNDLE_ID    override of the bundle id (default com.flyfamily.flybots,
//                            the App ID owned by paid team 77893PT2RV; the project
//                            default family.fly.flybots stays untouched)
//   FLYBOTS_BUILD_NUMBER     CFBundleVersion override (default: timestamp YYYYMMDDHHMM, strictly increasing)
//   FLYBOTS_MARKETING_VERSION  CFBundleShortVersionString override (default 1.0)
//   FLYBOTS_MIN_FREE_GIB     minimum free disk before any build step (default 3)
import { existsSync, readFileSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join, resolve } from "node:path"
import { createSign } from "node:crypto"

const root = resolve(import.meta.dir, "..")
const iosApp = join(root, "ios", "App")
const workspace = join(iosApp, "App.xcworkspace")
const outRoot = join(root, "ios", "App", "output", "testflight")
const args = process.argv.slice(2)
const stage = args[0] ?? "preflight"
const noSign = args.includes("--no-sign")

function loadEnvFile(): void {
  const file = join(root, ".testflight.env")
  if (!existsSync(file)) return
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = line.match(/^\s*(?:export\s+)?([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    const key = m?.[1]
    const value = m?.[2]
    if (key && value !== undefined && !(key in process.env)) process.env[key] = value.replace(/^["']|["']$/g, "")
  }
}
loadEnvFile()

const bundleId = process.env.FLYBOTS_IOS_BUNDLE_ID ?? "com.flyfamily.flybots"
const teamId = process.env.FLYBOTS_TEAM_ID ?? ""
const keyId = process.env.FLYBOTS_ASC_KEY_ID ?? ""
const issuerId = process.env.FLYBOTS_ASC_ISSUER_ID ?? ""
const minFreeGiB = Number(process.env.FLYBOTS_MIN_FREE_GIB ?? "3")

function ascKeyPath(): string | null {
  const explicit = process.env.FLYBOTS_ASC_KEY_PATH
  if (explicit && existsSync(explicit)) return explicit
  if (!keyId) return null
  const candidates = [
    join(homedir(), ".appstoreconnect", "private_keys", `AuthKey_${keyId}.p8`),
    join(homedir(), ".private_keys", `AuthKey_${keyId}.p8`),
    join(homedir(), "private_keys", `AuthKey_${keyId}.p8`),
    join(root, ".release-keys", `AuthKey_${keyId}.p8`),
  ]
  return candidates.find((p) => existsSync(p)) ?? null
}

function freeGiB(): number {
  const r = Bun.spawnSync(["df", "-k", root], { stdout: "pipe" })
  const line = r.stdout.toString().trim().split("\n")[1] ?? ""
  const availKib = Number(line.split(/\s+/)[3] ?? "0")
  return availKib / 1024 / 1024
}

function requireDisk(): void {
  const free = freeGiB()
  console.log(`disk free: ${free.toFixed(1)} GiB (minimum ${minFreeGiB} GiB)`)
  if (!(free >= minFreeGiB)) {
    throw new Error(`only ${free.toFixed(1)} GiB free; free up space before building (nothing was built)`)
  }
}

function run(cmd: string[], cwd: string = root): string {
  console.log(`$ ${cmd.join(" ")}`)
  const r = Bun.spawnSync(cmd, { cwd, stdout: "inherit", stderr: "inherit", env: { ...process.env, LANG: "en_US.UTF-8", LC_ALL: "en_US.UTF-8" } })
  if (r.exitCode !== 0) throw new Error(`${cmd[0]} failed with exit ${r.exitCode}`)
  return ""
}

function runCapture(cmd: string[], cwd: string = root): string {
  const r = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" })
  if (r.exitCode !== 0) throw new Error(`${cmd.join(" ")} failed: ${r.stderr.toString().trim()}`)
  return r.stdout.toString()
}

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url")
}

function ascJwt(): string {
  const keyPath = ascKeyPath()
  if (!keyId || !issuerId || !keyPath) {
    throw new Error(
      "ASC API credentials missing: set FLYBOTS_ASC_KEY_ID, FLYBOTS_ASC_ISSUER_ID and FLYBOTS_ASC_KEY_PATH " +
        "(AuthKey_<id>.p8 from App Store Connect > Users and Access > Integrations). Nothing was queried.",
    )
  }
  const now = Math.floor(Date.now() / 1000)
  const header = b64url(JSON.stringify({ alg: "ES256", kid: keyId, typ: "JWT" }))
  const payload = b64url(JSON.stringify({ iss: issuerId, iat: now, exp: now + 1100, aud: "appstoreconnect-v1" }))
  const pem = readFileSync(keyPath, "utf8")
  const der = createSign("SHA256").update(`${header}.${payload}`).sign({ key: pem, dsaEncoding: "ieee-p1363" })
  return `${header}.${payload}.${b64url(der)}`
}

async function ascGet(path: string): Promise<any> {
  const res = await fetch(`https://api.appstoreconnect.apple.com${path}`, {
    headers: { Authorization: `Bearer ${ascJwt()}` },
  })
  const body = (await res.json().catch(() => ({}))) as { errors?: unknown }
  if (!res.ok) throw new Error(`ASC ${path} -> HTTP ${res.status}: ${JSON.stringify(body.errors ?? body)}`)
  return body
}

async function findApp(): Promise<any | null> {
  const data = await ascGet(`/v1/apps?filter[bundleId]=${encodeURIComponent(bundleId)}&limit=1`)
  return data.data?.[0] ?? null
}

async function stageAsc(): Promise<void> {
  const app = await findApp()
  if (!app) {
    console.log(`no ASC app record for bundle id ${bundleId} under this API key's team.`)
    console.log("create it in App Store Connect > Apps > + (New App) with this bundle id, then rerun.")
    return
  }
  console.log(`app record: ${app.attributes.name} (${app.id}), bundle ${app.attributes.bundleId}`)
  const builds = await ascGet(`/v1/builds?filter[app]=${app.id}&sort=-uploadedDate&limit=5`)
  for (const b of builds.data ?? []) {
    console.log(`build ${b.attributes.version} processing=${b.attributes.processingState} uploaded=${b.attributes.uploadedDate}`)
  }
  if (!builds.data?.length) console.log("no builds uploaded yet")
}

function stagePreflight(): void {
  const free = freeGiB()
  console.log(`disk free: ${free.toFixed(1)} GiB (build minimum ${minFreeGiB} GiB) — ${free >= minFreeGiB ? "OK" : "INSUFFICIENT"}`)
  console.log(`xcodebuild: ${runCapture(["xcodebuild", "-version"]).split("\n")[0]}`)
  const identities = runCapture(["security", "find-identity", "-v", "-p", "codesigning"])
  const hasDistribution = /Apple Distribution|iPhone Distribution/.test(identities)
  console.log(`Apple Distribution identity in keychain: ${hasDistribution ? "present" : "MISSING (required for app-store export)"}`)
  const keyPath = ascKeyPath()
  console.log(`ASC API key: ${keyId && issuerId && keyPath ? `configured (${keyPath})` : "MISSING (FLYBOTS_ASC_KEY_ID / FLYBOTS_ASC_ISSUER_ID / FLYBOTS_ASC_KEY_PATH)"}`)
  console.log(`team id: ${teamId || "MISSING (FLYBOTS_TEAM_ID; must be the paid team that owns " + bundleId + ")"}`)
  console.log(`upload bundle id: ${bundleId} (synced into project.pbxproj by the archive stage; capacitor.config.ts untouched)`)
  const altool = Bun.spawnSync(["xcrun", "--find", "altool"], { stdout: "pipe" }).exitCode === 0
  console.log(`altool: ${altool ? "available via xcrun" : "MISSING"}`)
  if (!hasDistribution || !keyPath || !teamId) {
    console.log("gaps remain — see docs/testflight.md for where to obtain each credential")
  }
}

function syncAppBundleId(): void {
  const pbxproj = join(iosApp, "App.xcodeproj", "project.pbxproj")
  const text = readFileSync(pbxproj, "utf8")
  const updated = text.replace(/PRODUCT_BUNDLE_IDENTIFIER = [^;]+;/g, `PRODUCT_BUNDLE_IDENTIFIER = ${bundleId};`)
  if (updated !== text) {
    writeFileSync(pbxproj, updated)
    console.log(`synced PRODUCT_BUNDLE_IDENTIFIER in project.pbxproj to ${bundleId}`)
  }
}

function newestArchive(): string {
  if (!existsSync(outRoot)) throw new Error(`no archives under ${outRoot}; run the archive stage first`)
  const archives = readdirSync(outRoot)
    .filter((n) => n.endsWith(".xcarchive"))
    .map((n) => ({ n, m: statSync(join(outRoot, n)).mtimeMs }))
    .sort((a, b) => a.m - b.m)
  const last = archives[archives.length - 1]
  if (!last) throw new Error(`no .xcarchive under ${outRoot}; run the archive stage first`)
  return join(outRoot, last.n)
}

function stageArchive(): void {
  requireDisk()
  syncAppBundleId()
  run(["bun", "scripts/mobile-build.ts"])
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 12)
  const buildNumber = process.env.FLYBOTS_BUILD_NUMBER ?? stamp
  const marketing = process.env.FLYBOTS_MARKETING_VERSION ?? "1.0"
  const archivePath = join(outRoot, `Flybots-${marketing}-${buildNumber}.xcarchive`)
  mkdirSync(outRoot, { recursive: true })
  const cmd = [
    "xcodebuild",
    "-workspace", workspace,
    "-scheme", "App",
    "-configuration", "Release",
    "-destination", "generic/platform=iOS",
    "-archivePath", archivePath,
    "-derivedDataPath", join(outRoot, "DerivedData"),
    "-allowProvisioningUpdates",
    `MARKETING_VERSION=${marketing}`,
    `CURRENT_PROJECT_VERSION=${buildNumber}`,
    "archive",
  ]
  if (noSign) {
    cmd.push("CODE_SIGNING_ALLOWED=NO", "CODE_SIGNING_REQUIRED=NO", "CODE_SIGN_IDENTITY=", "CODE_SIGN_ENTITLEMENTS=")
  } else {
    if (!teamId) throw new Error("FLYBOTS_TEAM_ID is required for a signed archive (or pass --no-sign for a compile-only dry run)")
    cmd.push(`DEVELOPMENT_TEAM=${teamId}`)
  }
  run(cmd, iosApp)
  console.log(`archive: ${archivePath}`)
}

function archiveBundleId(archivePath: string): string {
  const plistPath = join(archivePath, "Info.plist")
  const appPath = runCapture(["/usr/libexec/PlistBuddy", "-c", "Print :ApplicationProperties:ApplicationPath", plistPath]).trim()
  return runCapture(["/usr/libexec/PlistBuddy", "-c", "Print :CFBundleIdentifier", join(archivePath, "Products", appPath, "Info.plist")]).trim()
}

function stageExport(): void {
  const archivePath = newestArchive()
  const archivedBundleId = archiveBundleId(archivePath)
  if (archivedBundleId !== bundleId) {
    throw new Error(
      `newest archive uses bundle id ${archivedBundleId}, expected ${bundleId}; ` +
        "rerun the archive stage so PRODUCT_BUNDLE_IDENTIFIER is injected (old archives predate the bundle id decision)",
    )
  }
  const exportDir = archivePath.replace(/\.xcarchive$/, "-export")
  const plist = join(outRoot, "ExportOptions-appstore.plist")
  if (!teamId) throw new Error("FLYBOTS_TEAM_ID is required for app-store export")
  writeFileSync(
    plist,
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>app-store-connect</string>
  <key>teamID</key><string>${teamId}</string>
  <key>destination</key><string>export</string>
  <key>signingStyle</key><string>manual</string>
  <key>signingCertificate</key><string>Apple Distribution</string>
  <key>provisioningProfiles</key>
  <dict>
    <key>${bundleId}</key><string>Flybots iOS AppStore</string>
  </dict>
  <key>uploadSymbols</key><true/>
</dict>
</plist>
`,
  )
  const cmd = [
    "xcodebuild", "-exportArchive",
    "-archivePath", archivePath,
    "-exportPath", exportDir,
    "-exportOptionsPlist", plist,
  ]
  run(cmd, iosApp)
  console.log(`exported: ${exportDir}`)
}

function exportedIpa(): string {
  const exportDir = newestArchive().replace(/\.xcarchive$/, "-export")
  if (!existsSync(exportDir)) throw new Error(`no export at ${exportDir}; run the export stage first`)
  const ipa = readdirSync(exportDir).find((n) => n.endsWith(".ipa"))
  if (!ipa) throw new Error(`no .ipa in ${exportDir}`)
  return join(exportDir, ipa)
}

function stageUpload(): void {
  const ipa = exportedIpa()
  if (!keyId || !issuerId || !ascKeyPath()) {
    throw new Error("ASC API credentials missing; upload not attempted (see docs/testflight.md)")
  }
  run([
    "xcrun", "altool", "--upload-app",
    "--type", "ios",
    "--file", ipa,
    "--apiKey", keyId,
    "--apiIssuer", issuerId,
  ])
  console.log("upload accepted by altool; ASC processing starts asynchronously — check with the status stage")
}

async function stageStatus(): Promise<void> {
  const app = await findApp()
  if (!app) throw new Error(`no ASC app record for ${bundleId}; nothing to check`)
  const builds = await ascGet(`/v1/builds?filter[app]=${app.id}&sort=-uploadedDate&limit=3`)
  if (!builds.data?.length) throw new Error("no builds visible in ASC yet (processing can take minutes)")
  for (const b of builds.data) {
    console.log(`build ${b.attributes.version}: ${b.attributes.processingState} (uploaded ${b.attributes.uploadedDate})`)
  }
  const latest = builds.data[0]
  if (latest.attributes.processingState !== "VALID") {
    console.log("latest build not VALID yet; rerun status later. TestFlight internal testing also needs")
    console.log("export compliance answered and the build added to an internal group in App Store Connect.")
  } else {
    console.log("latest build is VALID and available to TestFlight once assigned to a test group")
  }
}

const stages: Record<string, () => void | Promise<void>> = {
  preflight: stagePreflight,
  asc: stageAsc,
  archive: stageArchive,
  export: stageExport,
  upload: stageUpload,
  status: stageStatus,
  all: async () => {
    stagePreflight()
    stageArchive()
    stageExport()
    stageUpload()
    await stageStatus()
  },
}

const fn = stages[stage]
if (!fn) {
  console.error(`unknown stage '${stage}'; expected one of: ${Object.keys(stages).join(", ")}`)
  process.exit(1)
}
try {
  await fn()
} catch (err) {
  console.error(String(err instanceof Error ? err.message : err))
  process.exit(1)
}