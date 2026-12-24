// Runs one `voxloom <words> --json` on the engine Flybots uses on this computer and reads its answer.
import { spawn as nodeSpawn, type ChildProcess } from "node:child_process"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { lastLine } from "./origin.ts"
import type { Spawn } from "./remote.ts"
import type { SidecarManager } from "./sidecar.ts"

export interface EngineCommand {
  sidecar: Pick<SidecarManager, "cliCommand" | "childEnv">
  /** Starts the sentence shown when it did not work. */
  failure: string
  spawn?: Spawn
  timeoutMs?: number
}

/** `input` goes to its standard input, never to its arguments. */
export function engineCommand({ sidecar, failure, spawn = nodeSpawn, timeoutMs = 20_000 }: EngineCommand, words: readonly string[], input = ""): Promise<Record<string, unknown>> {
  const command = sidecar.cliCommand([...words, "--json"])
  if (command === null) return Promise.reject(new AgentApiError("unavailable", "这台电脑上的引擎还没有准备好，请稍后再试。", 0))
  return new Promise((resolve, reject) => {
    const failed = (text: string): void => reject(new AgentApiError("unavailable", text === "" ? `${failure}，请更新 Flybots 后再试。` : `${failure}：${text}`, 0))
    let child: ChildProcess
    try { child = spawn(command.file, command.args, { stdio: ["pipe", "pipe", "pipe"], env: { ...sidecar.childEnv() } as NodeJS.ProcessEnv, windowsHide: true, shell: false }) } catch { failed(""); return }
    let stdout = "", stderr = ""
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs)
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => { stdout = (stdout + chunk).slice(-65_536) })
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => { stderr = (stderr + chunk).slice(-4_096) })
    child.stdin?.on("error", () => undefined)
    child.stdin?.end(input)
    child.once("error", () => { clearTimeout(timer); failed("") })
    child.once("close", (code) => {
      clearTimeout(timer)
      if (code !== 0) { failed(lastLine(stderr)); return }
      try { resolve(JSON.parse(stdout) as Record<string, unknown>) } catch { failed("") }
    })
  })
}
