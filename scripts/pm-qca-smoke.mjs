// Exercise the packaged QCA workspace with synthetic IPC only. No real agent,
// clipboard, relay, or user data is accessed. Pass pack/dist/renderer as argv[2].
import { chromium } from "playwright-core"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { existsSync } from "node:fs"
import assert from "node:assert/strict"

if (!process.argv[2]) throw new Error("Usage: node scripts/pm-qca-smoke.mjs <pack/dist/renderer>")
const pagePath = resolve(process.argv[2], "qca.html")
if (!existsSync(pagePath)) throw new Error(`Packaged QCA page is missing: ${pagePath}`)
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport: { width: 1220, height: 780 } })
  const errors = []
  page.setDefaultTimeout(4000)
  page.on("pageerror", error => errors.push(error.message))
  await page.addInitScript(() => {
    const ok = value => ({ ok: true, value: structuredClone(value) })
    const contacts = [
      { id: "link", name: "Orchid PM", fingerprint: "fixture-print", state: "active", status: "Active" },
      { id: "waiting", name: "Iris PM", fingerprint: "fixture-pending", state: "pending", status: "Waiting for authorization" },
    ]
    const threads = [{ id: "thread", state: "INPUT_REQUIRED", cancelling: false, messages: [
      { id: "m1", role: "ROLE_USER", text: "Earlier message" },
      { id: "m2", role: "ROLE_AGENT", text: "Which color?" },
    ] }]
    window.pmCalls = []
    const a2aShell = {
      bots: async () => ok([]), // PM must come from pmChat, not this list.
      historyRead: async () => ok({}),
      historyWrite: async () => ok(null),
      paste: async () => ok({ pmOpened: true, contactId: "link" }),
      remove: async () => ok(null),
      pmChat: async input => {
        window.pmCalls.push(structuredClone(input))
        if (input.op === "list") return ok({ contacts })
        if (!contacts.some(contact => contact.id === input.contactId)) throw Error("wrong contact")
        if (input.op === "send") {
          if (input.contactId !== "link") throw Error("sent to wrong contact")
          if (input.threadId === "thread") {
            threads[0].messages.push({ id: input.submission, role: "ROLE_USER", text: input.text },
              { id: "reply", role: "ROLE_AGENT", text: "Color received" })
            threads[0].state = "COMPLETED"
          } else threads.unshift({ id: "thread2", state: "WORKING", cancelling: false,
            messages: [{ id: input.submission, role: "ROLE_USER", text: input.text }] })
        }
        return ok({ contacts, conversation: { contactId: input.contactId, threads: input.contactId === "link" ? threads : [] } })
      },
    }
    const qcaShell = new Proxy({
      credentialState: async region => ok({ region, state: "missing" }),
      catalog: async input => ok({ region: input?.region ?? "global", bots: [], environments: [], identities: [], fetchedAt: 1 }),
      notificationState: async () => ok({ state: "unavailable" }),
    }, { get(target, key) { return key in target ? target[key] : async () => ok({}) } })
    window.flybots = new Proxy({
      a2aShell, qcaShell,
      fullscreenStatus: async () => ok(false),
      onFullscreenChanged: () => () => {},
      onSecureEnded: () => () => {},
      onQcaSession: () => () => {},
    }, { get(target, key) {
      if (key in target) return target[key]
      if (String(key).startsWith("on")) return () => () => {}
      return async () => ({ ok: false, error: { code: "unavailable", message: "Synthetic fixture is offline" } })
    } })
  })
  await page.goto(pathToFileURL(pagePath).href)
  try {
    await page.locator(".bot-row").filter({ hasText: "Orchid PM" }).click()
    await page.getByText("Which color?", { exact: true }).waitFor()
    const field = page.locator(".composer textarea")
    for (const [text, expected] of [["Green", "Color received"], ["One more", "One more"]]) {
      await field.fill(text)
      await page.getByRole("button", { name: "Send", exact: true }).click()
      await page.getByText(expected, { exact: true }).first().waitFor()
    }
    const sends = (await page.evaluate(() => window.pmCalls)).filter(call => call.op === "send")
    assert.equal(sends.length, 2)
    assert(sends.every(call => call.contactId === "link"))
    assert.equal(sends[0].threadId, "thread")
    assert(!sends[1].threadId && sends[0].submission !== sends[1].submission)
    await page.locator(".bot-row").filter({ hasText: "Iris PM" }).click()
    await page.getByText("Waiting for authorization", { exact: true }).first().waitFor()
    assert(await field.isDisabled())
    assert.equal(await page.getByText("Color received", { exact: true }).count(), 0)
    await page.getByRole("button", { name: "Import agent" }).click()
    await page.getByRole("button", { name: "Paste connection" }).click()
    await page.getByText("Color received", { exact: true }).waitFor()
    assert.deepEqual(errors, [])
    console.log("PASS QCA: PM roster, history, original-task reply, new request, pending contact, and paste import")
  } catch (error) {
    console.error(errors.slice(0, 3), (await page.locator("body").innerText()).slice(0, 900))
    throw error
  }
} finally { await browser.close() }
