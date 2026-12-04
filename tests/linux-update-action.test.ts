import { expect, test } from "bun:test"
import { linuxUpdateAction } from "../src/main/linux-update.ts"
import { CHANNELS, CHANNEL_SURFACES, parsers } from "../src/shared/ipc.ts"

test("only the main window can ask for a check and it cannot supply an archive path", () => {
  expect(CHANNEL_SURFACES[CHANNELS.checkForUpdates]).toEqual(["main"])
  expect(parsers[CHANNELS.checkForUpdates](undefined)).toBeUndefined()
  expect(() => parsers[CHANNELS.checkForUpdates]({ path: "/tmp/other" })).toThrow()
})

test("the desktop confirms an install once, pins the approved version and restarts only after success", async () => {
  const calls: (string | undefined)[] = []
  const prompts: string[] = []
  const restarts: string[] = []
  const check = linuxUpdateAction({
    runningVersion: "0.1.3",
    async run(expected) { calls.push(expected); return { version: "0.1.4", status: expected ? "installed" : "available" } },
    async notice({ message, action }) { prompts.push(message); return action === "Install and restart" },
    restart: version => { restarts.push(version) },
  })
  await Promise.all([check(), check()])
  expect(calls).toEqual([undefined, "0.1.4"])
  expect(prompts).toHaveLength(1)
  expect(restarts).toEqual(["0.1.4"])
})

test("cancel and current versions never install or restart; a CLI-updated version needs only a restart", async () => {
  for (const [status, version, approve, expectedRestarts] of [
    ["available", "0.1.4", false, 0], ["current", "0.1.3", true, 0], ["current", "0.1.4", true, 1],
  ] as const) {
    const calls: (string | undefined)[] = []
    let restarts = 0
    await linuxUpdateAction({
      runningVersion: "0.1.3",
      async run(expected) { calls.push(expected); return { status, version } },
      async notice({ action }) { if (expectedRestarts) expect(action).toBe("Restart"); return approve },
      restart: () => { restarts++ },
    })()
    expect(calls).toEqual([undefined])
    expect(restarts).toBe(expectedRestarts)
  }
})

test("a share change or verification failure is shown without interrupting the running app", async () => {
  for (const failure of ["changed", "invalid package"]) {
    const notices: string[] = []
    let restarts = 0
    await linuxUpdateAction({
      runningVersion: "0.1.3",
      async run(expected) {
        if (!expected) return { status: "available", version: "0.1.4" }
        if (failure === "changed") return { status: "current", version: "0.1.5" }
        throw new Error(failure)
      },
      async notice({ message, detail }) { notices.push(message + detail); return true },
      restart: () => { restarts++ },
    })()
    expect(notices).toHaveLength(2)
    expect(notices[1]).toContain(failure)
    expect(restarts).toBe(0)
  }
})
