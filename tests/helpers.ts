import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { SidecarManager } from "../src/main/sidecar.ts"
import type { SidecarView } from "../src/shared/model.ts"

const created: string[] = []

/** A short temp directory (`/tmp/fb-XXXX`: unix socket paths under it must stay short). Removed by `cleanup()`.
 * Canonicalised: on macOS `/tmp` is a symlink, and VoxLoom refuses account paths that contain one. */
export function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(process.env.FLYBOTS_TEST_TMPDIR || "/tmp", "fb-")))
  created.push(dir)
  return dir
}

/** Plugin package files under a VoxLoom data directory are read-only: make everything writable before removing it. */
function makeWritable(path: string): void {
  try {
    if (lstatSync(path).isSymbolicLink()) return // a link into another checkout (VoxLoom's node_modules) is never touched
    chmodSync(path, 0o700)
    if (lstatSync(path).isDirectory()) for (const name of readdirSync(path)) makeWritable(join(path, name))
  } catch { /* gone already */ }
}

export function cleanup(): void {
  for (const dir of created.splice(0)) { makeWritable(dir); rmSync(dir, { recursive: true, force: true }) }
}

/** Writes an executable `/bin/sh` script and returns its path. */
export function script(dir: string, name: string, body: string): string {
  mkdirSync(dir, { recursive: true })
  const path = join(dir, name)
  writeFileSync(path, `#!/bin/sh\n${body}\n`)
  chmodSync(path, 0o755)
  return path
}

export const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

export async function waitFor(check: () => boolean, ms = 5_000, what = "condition"): Promise<void> {
  const deadline = Date.now() + ms
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`)
    await sleep(10)
  }
}

export function waitForState(manager: Pick<SidecarManager, "view" | "onChange">, state: SidecarView["state"], ms = 5_000): Promise<SidecarView> {
  return new Promise((resolve, reject) => {
    if (manager.view.state === state) { resolve(manager.view); return }
    const timer = setTimeout(() => { off(); reject(new Error(`timed out waiting for sidecar state ${state}; it is ${manager.view.state}`)) }, ms)
    const off = manager.onChange((view) => { if (view.state === state) { clearTimeout(timer); off(); resolve(view) } })
  })
}

export const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true } catch { return false } }
