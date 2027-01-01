// Headless smoke for the real built desktop page, using only synthetic IPC.
import { chromium } from "playwright-core"
import { resolve } from "node:path"
import { pathToFileURL } from "node:url"
import assert from "node:assert/strict"
const browser = await chromium.launch()
try {
  const page = await browser.newPage({ viewport:{width:1220,height:780} })
  const errors = []
  page.setDefaultTimeout(3000)
  page.on("pageerror",e=>errors.push(e.stack))
  await page.addInitScript(() => {
    const snap = { role:"flybots", fingerprint:"self",binding:null, network:{mode:"auto"},connection:"online",
      contacts:[{direction:"out",id:"link",name:"Orchid PM",state:"active",fingerprint:"abcdef"},
        {direction:"out",id:"old",name:"Orchid PM",state:"revoked",fingerprint:"abcdef"},
        {direction:"out",id:"wait",name:"Iris",state:"pending",fingerprint:"ghijkl"}],
      tasks:[{id:"thread",contextId:"first",direction:"out",contactId:"link",state:"input",revision:1,
        messages:[{messageId:"old",author:"requester",text:"Earlier message"},{messageId:"answer",author:"owner",text:"Which color?"}]}] }
    const ok = value => ({ok:true,value:structuredClone(value)})
    window.sends=[]
    window.flybots = new Proxy({
      pmLink:async command=>{
        if(command.op==="send"){
          window.sends.push(command)
          const m = {messageId:command.messageId,author:"requester",text:command.text}
          if(command.taskId === "thread") {
            snap.tasks[0].state="completed"
            snap.tasks[0].messages.push(m,{messageId:"receipt",author:"owner",text:"Color received"})
          } else snap.tasks.unshift({id:"new",contextId:"new",direction:"out",contactId:"link",state:"working",revision:1,messages:[m]})
        }
        return ok(snap)
      },
      bots:async()=>ok([{kind:"voxloom",name:"Local",id:"voxloom",capabilities:{}}]),
      agents:async()=>ok([]),
      previewA2aImport:async()=>ok({status:"pm_imported",contactId:"link"}),
      onboarding:async()=>ok({conversations:[]}),
    }, {get(target, key) {
      if(key in target) return target[key]
      if(String(key).startsWith("on")) return ()=>()=>{}
      return async()=>({ok:false,error:{code:"unavailable",message:"Local fixture is offline"}})
    }})
  })
  await page.goto(pathToFileURL(resolve(process.argv[2] ?? "dist/renderer","index.html")).href)
  try {
    await page.locator(".agent-name").filter({hasText:"Orchid PM"}).click()
    await page.getByText("Which color?",{exact:true}).waitFor()
    const field=page.locator(".composer textarea")
    for(const [text, expected] of [["Green","Color received"],["One more","One more"]]){
      await field.fill(text)
      await field.press("Enter")
      await page.getByText(expected,{exact:true}).first().waitFor()
    }
    const calls=await page.evaluate(()=>window.sends)
    assert.equal(calls.length,2)
    assert(calls.every(x=>x.contactId==="link"))
    assert.equal(calls[0].taskId,"thread")
    assert(!calls[1].taskId && calls[0].messageId!==calls[1].messageId)
    assert(!(await page.locator("body").innerText()).includes("New request"))
    await page.locator(".agent-name").filter({hasText:"Iris"}).click()
    assert(await field.isDisabled())
    assert.equal(await page.getByText("Color received",{exact:true}).count(),0)
    await page.locator(".rail-import").click()
    await page.getByText("从剪贴板粘贴连接",{exact:true}).click()
    await page.getByText("Color received",{exact:true}).waitFor()
    assert.deepEqual(errors,[])
    console.log("PASS desktop: persisted roster, input task, next turn, read-only pending peer, regular import opens chat")
  } catch(e) {console.log(errors.slice(0,3),(await page.locator("body").innerText()).slice(0,600));throw e}
} finally {await browser.close()}
