// The About box: what this build is, from facts generated at build time (`dist/build-info.json`) and what the running
// app reports. No network: nothing here asks a server anything.
import type { BundledCheck } from "./bundled-voxloom.ts"

export interface BuildInfo { version: string; commit: string | null; dirty: boolean; builtAt: string; /** The account server the publisher built in. */ accountServer?: string }

export function parseBuildInfo(text: string | null): BuildInfo | null {
  if (text === null) return null
  let raw: unknown
  try { raw = JSON.parse(text) } catch { return null }
  if (typeof raw !== "object" || raw === null) return null
  const r = raw as Record<string, unknown>
  if (typeof r.version !== "string" || typeof r.builtAt !== "string") return null
  return { version: r.version.slice(0, 64), commit: typeof r.commit === "string" ? r.commit.slice(0, 64) : null, dirty: r.dirty === true, builtAt: r.builtAt.slice(0, 40), ...(typeof r.accountServer === "string" && r.accountServer.length <= 320 ? { accountServer: r.accountServer } : {}) }
}

export interface AboutInput {
  appVersion: string
  electronVersion: string
  sdkVersion: string
  apiMajor: number
  apiRevision: number
  build: BuildInfo | null
  /** The packaged VoxLoom's check, or null when this build bundles none. */
  bundled: BundledCheck | null
  packaged: boolean
}

export function aboutText(input: AboutInput): { title: string; message: string; detail: string } {
  const build = input.build
  const source = build === null ? "unknown build (no build info)" : `${build.commit === null ? "no git commit" : `commit ${build.commit}${build.dirty ? " (with uncommitted changes)" : ""}`}, built ${build.builtAt}`
  const bundled = input.bundled === null ? "none (uses the voxloom you installed)" : input.bundled.ok ? (input.bundled.version ?? "version unknown") : "REFUSED: it does not match its checksum"
  return {
    title: "About Flybots",
    message: `Flybots ${input.appVersion}`,
    detail: [
      `Electron ${input.electronVersion}`,
      `Agent client SDK ${input.sdkVersion}`,
      `Agent API v${input.apiMajor}, contract revision ${input.apiRevision}`,
      `Bundled VoxLoom: ${bundled}`,
      `Build: ${source}${input.packaged ? "" : " (running from source)"}`,
    ].join("\n"),
  }
}
