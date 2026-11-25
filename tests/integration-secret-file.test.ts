// A credential FILE through the secure-input path against a REAL `voxloom up` (the vendored commit, which has `secretFiles`): a stdio MCP
// server is added with one secret file; the Change asks for `file:<name>` (kind file); a file is chosen with a fake dialog standing in for
// the native one (the real reader, the real service, no Electron) and its content reaches the engine only through the one decision call.
// Then the server lists the file as configured, and neither the content nor the chosen file's path is in anything Flybots projected.
// One more case rotates that credential (`rotate_mcp_server_credentials`, slot `file:<name>`) the same way.
import { afterAll, describe, expect, test } from "bun:test"
import { execFile } from "node:child_process"
import { chmodSync, mkdirSync, writeFileSync } from "node:fs"
import { promisify } from "node:util"
import { join } from "node:path"
import { createCore } from "../src/main/core.ts"
import { readBundleFile } from "../src/main/bundle-files.ts"
import { noDesktop, type DesktopHooks } from "../src/main/desktop.ts"
import { CHANNELS } from "../src/shared/ipc.ts"
import type { ChangeView, Result, SecureEndedView, SecureRequestView, SecureSubmitOutcome } from "../src/shared/model.ts"
import { cleanup, tempDir, waitFor } from "./helpers.ts"
import { extractCommittedVoxloom, committedVoxloomProblem } from "./voxloom-source.ts"

afterAll(cleanup)

const problem = committedVoxloomProblem()
if (problem !== null) console.warn(`[integration-secret-file] skipped: ${problem}`)
const suite = problem === null ? describe : describe.skip

const CONTENT = "-----BEGIN CERTIFICATE-----\nCANARY-FILE-LINE-1111111111\nCANARY-FILE-LINE-2222222222\n-----END CERTIFICATE-----\n"
const ROTATED = "-----BEGIN CERTIFICATE-----\nROTATED-CANARY-LINE-3333333333\n-----END CERTIFICATE-----\n"
const ok = <T>(result: unknown): T => { const r = result as Result<T>; if (!r.ok) throw new Error(`call failed: ${JSON.stringify(r.error)}`); return r.value }

suite("a secret file through the secure-input service against the real VoxLoom", () => {
  test("add_stdio_mcp_server with secretFiles: chosen by main, configured on the engine, nothing projected carries the content or the path", async () => {
    const source = extractCommittedVoxloom()
    const dir = tempDir()
    const bin = join(dir, "voxloom")
    writeFileSync(bin, `#!/bin/sh\nexec ${process.execPath} ${source} "$@"\n`)
    chmodSync(bin, 0o755)
    const picked = join(dir, "picked-secret-dir")
    const certPath = join(picked, "client-cert.pem")
    const rotatedPath = join(picked, "rotated.pem")
    mkdirSync(picked, { recursive: true })
    writeFileSync(certPath, CONTENT); writeFileSync(rotatedPath, ROTATED)
    const env = { ...process.env, HOME: join(dir, "home"), BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0", VOXLOOM_DATA_DIR: undefined, FLYBOTS_VOXLOOM_BIN: undefined, FLYBOTS_VOXLOOM_DATA_DIR: undefined }
    const ended: SecureEndedView[] = []
    const desktop: DesktopHooks = { ...noDesktop, secureEnded: (view) => { ended.push(view) } }
    let next = certPath
    const core = createCore({
      sidecar: { binSetting: bin, dataDir: join(dir, "d"), env, readyTimeoutMs: 60_000 }, appVersion: "test", openExternal: () => undefined, desktop,
      secureFiles: { chooseOpenPath: async () => next, read: (path, max) => readBundleFile(path, max) },
    })
    const main = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "main" })
    const secure = (channel: keyof typeof core.handlers, payload?: unknown) => core.handlers[channel](payload, { sink: { send: () => true }, surface: "secure" })
    const door = <T>(fn: (backend: any) => Promise<T>): Promise<T> => core.registry.call("voxloom", fn)
    const projected: unknown[] = []
    // The engine's own listing of its MCP servers: `voxloom mcp list --json` (the data `list_mcp_servers` is built from, with each secret file's
    // `configured`), run against the signed-in account's tenant directory, where the engine keeps that account's servers. The Agent API has no read for it.
    const listed = async (): Promise<any[]> => {
      const tenant = join(dir, "d", "users", core.keys.current()!.account.accountId)
      const command = core.sidecar.cliCommand(["mcp", "list", "--json"])!
      const args = command.args.map((word, index, all) => (all[index - 1] === "--data-dir" ? tenant : word))
      const { stdout } = await promisify(execFile)(command.file, args, { cwd: dir, env: { ...env, HOME: join(dir, "home") } as NodeJS.ProcessEnv })
      const parsed = JSON.parse(stdout)
      return (Array.isArray(parsed) ? parsed : parsed.servers ?? []) as any[]
    }
    try {
      await core.start()
      await waitFor(() => core.keys.login === "ok", 60_000, `login (sidecar ${JSON.stringify(core.sidecar.view)})`)
      const bots = ok<Array<{ capabilities: { changeFields: boolean } }>>(await main(CHANNELS.botsList))
      expect(bots[0]!.capabilities.changeFields).toBe(true)

      // 1. The Change: an app-origin Change for the one tool, naming a file by `name` and the variable that will point to it.
      const created = await door<any>((b) => b.createChange({ tool: "add_stdio_mcp_server", args: { serverId: "tool-x", label: "Tool X", command: "sh", args: ["-c", "true"], secretEnvNames: [], secretFiles: [{ name: "client-cert", env: "CLIENT_CERT_FILE" }] } }))
      const changeId = created.change.changeId as string
      expect(created.change.state).toBe("pending")
      expect(created.change.fields).toEqual([{ name: "file:client-cert", label: expect.any(String), secret: true, kind: "file" }])

      // 2. What the chat window sees: the field, its kind, no content.
      const chatView = ok<ChangeView>(await main(CHANNELS.changesGet, { botId: "voxloom", changeId }))
      projected.push(chatView)
      expect(chatView.fields).toEqual([{ name: "file:client-cert", label: expect.any(String), secret: true, kind: "file" }])
      expect(chatView).toMatchObject({ state: "pending" })

      // 3. The secure window: opened for it, chooses the file (main reads it), submits nothing typed.
      expect(ok<{ status: string }>(await main(CHANNELS.secureOpen, { botId: "voxloom", changeId })).status).toBe("opened")
      const view = ok<SecureRequestView>(await secure(CHANNELS.secureRequest)); projected.push(view)
      expect(view.fields).toMatchObject([{ name: "file:client-cert", kind: "file" }])
      const chosen = ok<{ status: string; name: string; bytes: number }>(await secure(CHANNELS.secureChooseFile, { requestId: view.requestId, field: "file:client-cert" })); projected.push(chosen)
      expect(chosen).toEqual({ status: "loaded", name: "client-cert.pem", bytes: new TextEncoder().encode(CONTENT).length })
      projected.push(ok<SecureRequestView>(await secure(CHANNELS.secureRequest)))
      const submitted = ok<SecureSubmitOutcome>(await secure(CHANNELS.secureSubmit, { requestId: view.requestId, values: {} })); projected.push(submitted)
      expect(submitted).toEqual({ status: "done" })
      expect(core.secure.view()).toBeNull()

      // 4. The engine applied it: the server is listed, its file configured; the file is named, never shown.
      const after = await door<any>((b) => b.getChange(changeId)); projected.push(after)
      expect(after.state).toBe("applied")
      const servers = await listed()
      const server = servers.find((s: any) => s.serverId === "tool-x")
      expect(server).toBeTruthy()
      expect(server.secretFiles).toEqual([{ name: "client-cert", env: "CLIENT_CERT_FILE", configured: true }])
      projected.push(servers)

      // 5. Rotating it: the same path (slot file:client-cert), a different file.
      const rotate = await door<any>((b) => b.createChange({ tool: "rotate_mcp_server_credentials", args: { serverId: "tool-x" } }))
      expect(rotate.change.fields).toEqual([{ name: "file:client-cert", label: expect.any(String), secret: true, kind: "file" }])
      next = rotatedPath
      ok(await main(CHANNELS.secureOpen, { botId: "voxloom", changeId: rotate.change.changeId }))
      const view2 = ok<SecureRequestView>(await secure(CHANNELS.secureRequest))
      expect(ok<{ status: string }>(await secure(CHANNELS.secureChooseFile, { requestId: view2.requestId, field: "file:client-cert" })).status).toBe("loaded")
      expect(ok<SecureSubmitOutcome>(await secure(CHANNELS.secureSubmit, { requestId: view2.requestId, values: {} }))).toEqual({ status: "done" })
      expect((await door<any>((b) => b.getChange(rotate.change.changeId))).state).toBe("applied")
      projected.push(await listed(), ended)

      // 6. Nothing Flybots projected (views, outcomes, events, the engine's own listing and Change records as the app read them) holds the content or the path (the chosen file's base name is shown on purpose).
      const everything = JSON.stringify(projected)
      for (const needle of ["CANARY", "BEGIN CERTIFICATE", "picked-secret-dir", certPath, rotatedPath, dir]) expect(everything).not.toContain(needle)
      // 7. A file that is binary is refused by main before anything reaches the engine.
      writeFileSync(join(picked, "bin.dat"), new Uint8Array([1, 2, 0, 3]))
      const again = await door<any>((b) => b.createChange({ tool: "rotate_mcp_server_credentials", args: { serverId: "tool-x" } }))
      next = join(picked, "bin.dat")
      ok(await main(CHANNELS.secureOpen, { botId: "voxloom", changeId: again.change.changeId }))
      const view3 = ok<SecureRequestView>(await secure(CHANNELS.secureRequest))
      expect(ok<{ status: string }>(await secure(CHANNELS.secureChooseFile, { requestId: view3.requestId, field: "file:client-cert" })).status).toBe("not_text")
      expect(ok<unknown>(await secure(CHANNELS.secureCancel, { requestId: view3.requestId })) ?? null).toBeNull()
      expect((await door<any>((b) => b.getChange(again.change.changeId))).state).toBe("pending")
    } finally { await core.stop() }
  }, 180_000)
})
