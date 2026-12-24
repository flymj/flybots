// Going back to before an upgrade: the app's own files, and the engine's backups behind the settings page.
import { afterAll, expect, test } from "bun:test"
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { backupAppFiles, UpgradeBackups } from "../src/main/upgrade-backups.ts"
import type { SidecarView } from "../src/shared/model.ts"
import { cleanup, script, tempDir } from "./helpers.ts"

afterAll(cleanup)

test("the app's files are copied once for each build, and three copies are kept", () => {
  const dir = tempDir(), copies = join(dir, "upgrade-backups"), day = (n: number) => new Date(Date.UTC(2026, 11, n))
  backupAppFiles(dir, "0.1.15 a", day(1))
  expect(existsSync(copies)).toBe(false) // a new profile has nothing to keep
  writeFileSync(join(dir, "settings.json"), "one", { mode: 0o600 }); mkdirSync(join(dir, "a2a")); writeFileSync(join(dir, "a2a/key.pem"), "k")
  backupAppFiles(dir, "0.1.15 a", day(2))
  expect(existsSync(copies)).toBe(false)
  for (const n of [3, 4, 5, 6]) backupAppFiles(dir, `0.1.16 ${n}`, day(n))
  expect(readdirSync(copies).sort()).toEqual(["20261204-000000", "20261205-000000", "20261206-000000"])
  expect(readFileSync(join(copies, "20261204-000000/settings.json"), "utf8")).toBe("one")
  expect(readFileSync(join(copies, "20261204-000000/a2a/key.pem"), "utf8")).toBe("k")
})

test("a backup is restored after a confirmation while the engine is stopped, which starts again even when it did not work", async () => {
  const dir = tempDir(), log = join(dir, "log"), A = "20261224-034000-aaaaaa"
  const binary = script(dir, "voxloom", [`echo "$*" >> ${log}`, `case "$*" in`, `*list*) echo '{"backups":[{"id":"${A}","at":5,"reason":"upgrade","from":null,"bytes":7},{"id":"../x","at":1,"bytes":1}],"skipped":{"at":3,"neededBytes":9,"freeBytes":1}}';;`,
    `*) [ -e ${log}.fail ] && { echo 'voxloom backup: disk trouble' >&2; exit 1; }; echo '{}';;`, "esac"].join("\n"))
  const did: string[] = [], state = { confirm: false, view: { state: "running" } as SidecarView }
  const backups = new UpgradeBackups({
    sidecar: { cliCommand: (words) => ({ file: binary, args: [...words] }), childEnv: () => ({ PATH: "/usr/bin:/bin" }), get view() { return state.view }, stop: async () => { did.push("stop") }, start: async () => { did.push("start"); return state.view } },
    desktop: { confirmBackup: async ({ action, at }) => { did.push(`${action} ${at}`); return state.confirm } },
  })
  const listed = { backups: [{ id: A, at: 5, reason: "upgrade" as const, bytes: 7 }], skipped: { at: 3, neededBytes: 9 } }
  expect(await backups.list()).toEqual(listed)
  await expect(backups.restore(A)).rejects.toMatchObject({ code: "not_granted" })
  await expect(backups.restore("20261224-034000-bbbbbb")).rejects.toMatchObject({ code: "not_found" })
  expect(did).toEqual(["restore 5"])
  state.confirm = true
  const first = backups.restore(A)
  await expect(backups.restore(A)).rejects.toThrow("请稍等")
  expect(await first).toEqual(listed)
  expect(did.slice(1)).toEqual(["restore 5", "stop", "start"])
  expect(readFileSync(log, "utf8")).toContain(`backup restore ${A} --json`)
  expect(await backups.delete(A)).toEqual(listed)
  expect(did.at(-1)).toBe("delete 5")
  writeFileSync(`${log}.fail`, "")
  await expect(backups.restore(A)).rejects.toThrow("disk trouble")
  expect(did.at(-1)).toBe("start")
  state.view = { state: "attached" }
  await expect(backups.restore(A)).rejects.toThrow("不是由 Flybots 启动")
})
