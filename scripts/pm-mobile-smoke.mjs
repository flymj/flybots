// Exercise the packaged web view with only a synthetic Capacitor plugin. No agent calls.
import { chromium } from "playwright-core"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import assert from "node:assert/strict"
// Capacitor builds its header from the Objective-C category, not from the
// synthetic plugin replies. A native registration omission must fail this test.
const bridge = readFileSync(new URL("../ios/App/App/FlybotsQcaPlugin.m",import.meta.url),"utf8")
const methods = [...bridge.matchAll(/CAP_PLUGIN_METHOD\((\w+), CAPPluginReturnPromise\)/g)].map(m => m[1])
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport:{width:430,height:890}, isMobile:true, hasTouch:true })
  page.setDefaultTimeout(3400)
  const errors = []
  page.on("pageerror", e => errors.push(e.message))
  await page.addInitScript(methods => {
    window.webkit = {messageHandlers:{bridge:{}}}
    const contact = { id:"link", name:"Orchid PM", fingerprint:"test-fingerprint", state:"active",status:"Active" }
    const contacts = [contact,{...contact,state:"revoked",id:"older"}]
    const replies = {credentialState:{region:"global",state:"missing"},catalog:{region:"global",bots:[],environments:[],identities:[],fetchedAt:1},
      accountState:{state:"signed_out"},notificationState:{state:"unavailable"},a2aBots:{bots:[]},a2aHistoryRead:{history:{}},
      a2aScan:{pmOpened:true,contactId:"link"},pmChat:{}}
    const threads = [{id:"thread",state:"INPUT_REQUIRED",cancelling:false,messages:[
      {id:"m",role:"ROLE_USER",text:"Earlier message"},{id:"n",role:"ROLE_AGENT",text:"Which color?"}]}]
    window.sends = []
    window.Capacitor = {
      PluginHeaders:[{name:"FlybotsQca",methods:methods.map(name=>({name,rtype:"promise"}))}],
      nativePromise: async (_,name,input) => {
        if (name === "pmLinks") {
          if (window.caseName === "nativeFailure") throw Error("synthetic-private-exception")
          if (window.caseName === "dismiss") return {}
          return {contactId:"link"}
        }
        if(name !== "pmChat") return replies[name]
        if(input.op === "list") {
          if (window.caseName === "readFailure") throw Error("synthetic-private-exception")
          return {contacts}
        }
        if(input.contactId !== "link") throw Error("wrong recipient")
        if(input.op === "send"){
          window.sends.push(input)
          if(input.threadId === "thread") {
            threads[0].messages.push({id:input.submission,role:"ROLE_USER",text:input.text},{id:"reply",role:"ROLE_AGENT",text:"Color received"})
            threads[0].state="COMPLETED"
          } else threads.unshift({id:"thread2",state:"WORKING",cancelling:false,messages:[{id:input.submission,role:"ROLE_USER",text:input.text}]})
        }
        return {contacts,conversation:{contactId:"link",threads}}
      }
    }
  }, methods)
  await page.goto(pathToFileURL(resolve(process.argv[2] ?? "dist/mobile","index.html")).href)
  try {
    const row = page.getByText("Orchid PM",{exact:true})
    const settings = page.getByText("Connection settings",{exact:true})
    await row.waitFor()
    for (const [mode, message] of [["nativeFailure","Could not open connection settings."],["readFailure","Could not load the selected Agent."]]) {
      await page.evaluate(mode => {window.caseName = mode}, mode)
      await settings.tap()
      await page.getByText(message,{exact:false}).waitFor()
      assert(!(await page.locator("body").innerText()).includes("synthetic-private-exception"))
      await row.waitFor()
    }
    await page.evaluate(() => {window.caseName = "dismiss"})
    await settings.tap()
    await page.getByText("Could not load the selected Agent.",{exact:false}).waitFor({state:"hidden"})
    await page.evaluate(() => {window.caseName = "select"})
    await settings.tap()
    await page.getByText("Which color?",{exact:true}).waitFor()
    await page.getByRole("button",{name:"Back to Bots"}).tap()
    await row.tap()
    await page.getByText("Which color?",{exact:true}).waitFor()
    const field = page.locator(".composer textarea")
    for (const [text, expected] of [["Green","Color received"],["One more","One more"]]) {
      await field.fill(text)
      await page.getByRole("button",{name:"Send",exact:true}).tap()
      await page.getByText(expected,{exact:true}).first().waitFor()
    }
    const sends = await page.evaluate(()=>window.sends)
    assert.equal(sends.length,2)
    assert.equal(sends[0].threadId,"thread")
    assert(!sends[1].threadId && sends[1].submission !== sends[0].submission)
    assert(sends.every(x => x.contactId === "link"))
    assert(!(await page.locator("body").innerText()).includes("New request"))
    await page.getByRole("button",{name:"Back to Bots"}).tap()
    await row.waitFor()
    assert.equal(await row.count(),1)
    assert.deepEqual(errors,[])
    console.log("PASS mobile packaged chat: settings selection, imported roster, tap, history, follow-up, next turn, back")
  } catch(e) { console.log(errors, (await page.locator("body").innerText()).slice(0,700)); throw e }
} finally { await browser.close() }
