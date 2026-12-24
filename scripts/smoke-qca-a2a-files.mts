// Run with node. Bundle the current renderer in memory so this check needs no dist tree.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import { chromium } from "playwright-core"

const renderer = execFileSync("bun", ["build", "src/renderer/qca-main.tsx", "--target=browser"], { encoding: "utf8", maxBuffer: 16 << 20 })
const source = readFileSync(new URL("qca-ui-smoke.mts", import.meta.url), "utf8")
const fixture = source.match(/function installFixture\(\): void \{[\s\S]*?^\}/m)?.[0]
assert(fixture, "Expected the shared workspace smoke fixture")
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(5000)
  page.on("pageerror", error => console.error(error))
  await page.route("https://workspace.test/", route => route.fulfill({ contentType: "text/html", body: '<div id="root"></div>' }))
  await page.goto("https://workspace.test/")
  await page.addStyleTag({ path: "src/qca-ui/qca.css" })
  await page.addScriptTag({ content: `${stripTypeScriptTypes(fixture)}
    installFixture()
    const api = window.flybots
    const actions = []
    const handle = '1234567890abcdef1234567890abcdef'
    api.a2aPickFiles = async () => ({ok:true, value:[{handle,name:'note.txt',sizeBytes:5,mediaType:'text/plain'}]})
    api.a2aShowFile = async input => { actions.push([input.action, input.name]); return {ok:true,value:null} }
    api.a2aSaveFiles = async input => { actions.push(["zip", ...input.files.map(file => file.name)]); return {ok:true,value:null} }
    const run = api.a2aShell.run
    api.a2aShell.run = async input => {
      const result = await run(input)
      if (input.op === 'start' && input.handles?.[0] === handle && !input.input) result.value.artifacts = [
        {revisionId:'sent-1',name:'note.txt',mediaType:'text/plain',sizeBytes:5,source:{direction:'sent'}},
        {revisionId:'recv-1',name:'reply.png',mediaType:'image/png',sizeBytes:42,source:{direction:'received'}},
        ...Array.from({length:7}, (_, i) => ({revisionId:'more-'+i,name:'section-'+i+'.md',mediaType:'text/markdown',sizeBytes:900+i,source:{direction:'received'}}))
      ]
      return result
    }` })
  await page.addScriptTag({ content: renderer, type: "module" })
  await page.locator(".bot-row", { hasText: "Peer" }).click()
  await page.locator(".qca-placeholder").getByRole("button", { name: "New conversation" }).click()
  const attach = page.getByLabel("Add attachment")
  await attach.click()
  await page.locator(".composer-files button").click()
  const send = page.getByLabel("Send", { exact: true })
  assert(await send.isDisabled())
  await attach.click()
  await send.click()
  await page.locator(".bubble-user .a2a-file", { hasText: "note.txt" }).waitFor()
  await page.locator(".chat-head-status", { hasText: "Ready" }).waitFor()
  const reply = page.locator(".bubble-agent .a2a-file", { hasText: "reply.png" })
  await reply.getByRole("button", { name: "Preview reply.png" }).click()
  await reply.getByRole("button", { name: "Save reply.png" }).click()
  assert.deepEqual(await page.evaluate("actions"), [["preview", "reply.png"], ["save", "reply.png"]])
  // Several files stand side by side, fold past a few, and go into one ZIP together.
  const files = page.locator(".bubble-agent .a2a-file")
  assert.equal(await files.count(), 5)
  const rows = new Set((await Promise.all((await files.all()).map(chip => chip.boundingBox()))).map(box => box?.y))
  assert(rows.size < 5, "Expected file chips to share rows")
  await page.getByRole("button", { name: "Save all 8 (ZIP)" }).click()
  assert.deepEqual((await page.evaluate("actions") as string[][]).at(-1)?.slice(0, 3), ["zip", "reply.png", "section-0.md"])
  assert.equal((await page.evaluate("actions") as string[][]).at(-1)?.length, 9)
  await page.getByRole("button", { name: "+3 more" }).click()
  assert.equal(await files.count(), 8)
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT })
  assert.equal(await page.locator(".composer-files").count(), 0)
  console.log("A2A attachment UI passed")
} finally {
  await browser.close()
}
