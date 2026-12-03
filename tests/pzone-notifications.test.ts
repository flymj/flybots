import { expect, test } from "bun:test"
import { PlazaNotifications } from "../src/main/pzone-notifications.ts"
import { savedPlazaNotice, type PlazaNotice, type PlazaRecipient } from "../src/main/pzone.ts"
import { waitFor } from "./helpers.ts"

test("a reply arriving after the local binding changed cannot notify the previous owner", async () => {
  const target = { key: "test", actorId: "actor", handle: "ember", token: "fixture", url: new URL("http://127.0.0.1:8140/a2a") }
  let recipients: PlazaRecipient[] = [target]
  let finish: ((value: PlazaNotice) => void) | undefined
  let recorded = false, shown = false
  const listener = new PlazaNotifications({
    recipients: async () => recipients,
    cursor: () => undefined,
    wait: () => new Promise<PlazaNotice>(resolve => { finish = resolve }),
    record: () => { recorded = true }, show: () => { shown = true }, open: () => {},
  })
  try {
    listener.start()
    await waitFor(() => !!finish, 1000, "first wait")
    recipients = []
    finish!({ sequence: 1, type: "reply", rootId: "01M8WN9FVY5B6YHDMGS0MVBYQW" })
    await new Promise(resolve => setImmediate(resolve))
    expect([recorded, shown]).toEqual([false, false])
  } finally { listener.stop() }
})

test("an invalid local notification does not become a thread link", () => {
  expect(savedPlazaNotice("corrupt")).toBeUndefined()
  expect(savedPlazaNotice(JSON.stringify({ type: "reply", sequence: 1, rootId: "https://example.test" }))).toBeUndefined()
})
