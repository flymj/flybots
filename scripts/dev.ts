// Development: build, start Electron on the build, rebuild when sources change. Reload the window (Ctrl/Cmd+R) to pick
// up renderer changes; main-process changes need a restart of this script.
import { spawn } from "node:child_process"
import { watch } from "node:fs"
import { join, resolve } from "node:path"
import { build } from "./build.ts"

const root = resolve(import.meta.dir, "..")
await build()
const electron = (await import("electron")).default as unknown as string // the package exports the binary path
const child = spawn(electron, [root], { stdio: "inherit", shell: false })
child.on("exit", (code) => process.exit(code ?? 0))

let timer: ReturnType<typeof setTimeout> | undefined
watch(join(root, "src"), { recursive: true }, () => {
  clearTimeout(timer)
  timer = setTimeout(() => { build().then(() => console.log("rebuilt"), (error) => console.error(String(error))) }, 150)
})
