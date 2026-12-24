import { expect, test } from "bun:test"
import { existsSync } from "node:fs"
import { chromium, type Page } from "playwright-core"

const chrome = process.platform === "darwin" ? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" : "/usr/bin/google-chrome"
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
  ?? (existsSync(chromium.executablePath()) ? chromium.executablePath() : chrome)
const browserTest = existsSync(executablePath) ? test : test.skip
const groupA = "质量问题支撑群", groupB = "发布进度群", groupC = "新项目群"
const scoped = (action: Record<string, unknown>) => ({ botId: "engine", ownerAccountId: "owner", agentId: "alice", action })

// Model the real authority at the bridge: each mutation is scoped and revision-checked,
// and the page must fetch its actual persisted state. No UI state is written by the fixture.
async function withDuties(scenario: (page: Page) => Promise<void>) {
  const result = await Bun.build({
    entrypoints: [import.meta.path],
    plugins: [{ name: "duties-panel-test-app", setup(build) {
      build.onLoad({ filter: /dingtalk-duties-panel\.test\.tsx$/ }, () => ({ loader: "tsx", contents: `
        import { useRef } from "react"
        import { createRoot } from "react-dom/client"
        import { Composer } from "../src/renderer/components/Composer.tsx"
        import { ConversationSidebar } from "../src/renderer/components/ConversationHeader.tsx"
        const group = { id:"g1", name:"质量问题支撑群", enabled:true, revision:7, instructions:"跟踪失败并提醒负责人",
          aliasOverride:["质量"], triggerAliases:["质量"], defaultReceiver:true, replyMode:"approval",
          monitorEnabled:true, monitorAction:"owner", selfTriggerEnabled:false, hostExecutionAuthorized:true }
        const twin = { id:"t1", name:"质量助手", enabled:true, revision:4, state:"ready",
          groups:[group,{...group,id:"g2",name:"发布进度群",revision:9,instructions:"整理当日里程碑"}] }
        const bobTwin = { ...twin,id:"t2",name:"Bob",groups:[{ ...group, id:"g3",name:"Bob 的工作群" }] }
        window.calls = []
        window.externalEdit = () => { group.instructions="同事已更新的职责"; group.revision++ }
        window.flybots = { dingTalkDuties: async request => {
          const { agentId, action } = request
          window.calls.push(structuredClone(request))
          const ok = value => ({ok:true,value:structuredClone(value)})
          if (window.accountChanged) return { ok:false, error:{code:"account_changed",message:"账号已变更，请重新打开 Agent。"} }
          if (agentId === "profiles") {
            if (action.kind === "diagnose") return ok({kind:"diagnose",state:"ready",path:"/engine/bin/dws",version:"1.0.52.1",canLogin:true,organizations:[{id:"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",label:"平头哥半导体",reason:"session_expired",canLogin:true}]})
            if (action.kind === "login") {
              if (action.targetId !== "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb") throw Error("Wrong organization")
              return ok({kind:"login",state:"pending",sessionId:"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",url:"https://login.dingtalk.com/oauth2/device/verify.htm?user_code=FIXTURE",expiresAt:Date.now()+30000})
            }
            if (action.kind === "loginStatus") return ok({kind:"login",state:"verified"})
            const allProfiles = [{id:"slot-a",label:"阿里巴巴"},{id:window.rotateProfile ? "slot-b-next" : "slot-b",label:"平头哥半导体",aliases:["张三"]}]
            const profiles = window.emptyPartial ? [] : window.unnamedOrganization ? [{id:"slot-a",label:"组织名待确认"}] : window.partialCatalog ? allProfiles.slice(0,1) : allProfiles
            const instances = profiles.filter(p => p.id !== "slot-b-next" && (p.id !== "slot-b" || !window.newProfile)).map(p => ({
              ...twin, name:"张三的分身", id:p.id+"-twin", profileId:p.id, profileLabel:p.label, groups:[{...group,name:"同名业务群"}]
            }))
            if (action.kind === "list") return ok({ kind:"list", organizationDirectory:"native", ...(window.orgFailures ? {unavailableOrganizations:window.orgFailures} : {}), ...((window.partialCatalog || window.emptyPartial) ? {organizationCatalogIncomplete:true} : {}), profiles, twins:instances })
            if (action.kind === "create") { if (action.profileId !== "slot-b") throw Error("Wrong profile for new twin"); window.newProfile=false; return ok({kind:"changed"}) }
            if (action.kind === "search") {
              if (window.searchOutcome==="denied") return {ok:false,error:{code:"unavailable",message:"钉钉本次搜索失败，请检查所选组织的群搜索权限。"}}
              if (window.searchOutcome) return ok({kind:"search",complete:window.searchOutcome==="empty",candidates:[]})
              const reply = ok({ kind:"search", complete:true,candidates:[{id:"from-"+action.twinId,name:"同名业务群",hint:"业务群",expiresAt:Date.now()+60000}] })
              if (window.delaySearch) return new Promise(resolve => { window.releaseSearch = () => resolve(reply) })
              return reply
            }
            if (action.kind === "bind") return ok({kind:"changed"})
            throw Error("Unexpected profile action")
          }
          if (agentId === "new" && action.kind === "list") return ok({kind:"list",organizationDirectory:"native",profiles:[{id:"slot",label:"平头哥半导体"}],twins:[]})
          if (agentId === "unsupported") return { ok:false, error:{code:"unsupported",message:"升级当前 VoxLoom 后再试。"} }
          if (action.kind === "list") return ok({ kind:"list", twins:[agentId === "alice" ? twin : bobTwin] })
          if (action.kind === "search") {
            const reply = ok({ kind:"search", complete:true, candidates:[{ id:"candidate",name:"新项目群",hint:"部门 B",expiresAt:Date.now()+60000 }] })
            if (window.delaySearch) return new Promise(resolve => { window.releaseSearch = () => resolve(reply) })
            return reply
          }
          if (agentId !== "alice" || action.twinId !== "t1") throw Error("Unexpected mutation target")
          if (action.kind === "configure") {
            const row = twin.groups.find(g => g.id === action.groupId)
            if (!row || row.revision !== action.expectedRevision) return {ok:false,error:{code:"revision_conflict",message:"群设置已被更新，请重新检查。"}}
            Object.assign(row, action.patch, {revision:row.revision+1})
          } else if (action.kind === "bind") {
            if (action.candidateId !== "candidate") throw Error("Wrong group search candidate")
            twin.groups.push({...group,id:"new",name:"新项目群",enabled:false,revision:1,hostExecutionAuthorized:false,
              aliasOverride:null,triggerAliases:[],defaultReceiver:false,monitorEnabled:false})
          } else throw Error("Unexpected mutation")
          return ok({kind:"changed"})
        }}
        window.sent = []
        function TestConversation({ agentId, request, refreshKey }) {
          const composer = useRef(null)
          return <>
            <Composer key={agentId} ref={composer} agentName={agentId} gate={{enabled:true,reason:null,canCancel:false}}
              notice={null} onCancel={() => {}} onSend={async text => { window.sent.push({ agentId, text }); return true }} />
            <ConversationSidebar agentRef={agentId} schedules={[]} schedulesSupported={false} schedulesError={null}
              onQuickFill={text => composer.current?.fill(text)}
              dutyPanel={{botId:"engine",ownerAccountId:"owner",agentId,request,refreshKey}} />
          </>
        }
        const root = createRoot(document.getElementById("root"))
        window.openAgent = (agentId, request, refreshKey) => root.render(<TestConversation {...{agentId,request,refreshKey}} />)
        window.openAgent("alice")
      ` }))
    } }],
  })
  if (!result.success) throw new Error(result.logs.map(String).join("\n"))
  const browser = await chromium.launch({ executablePath })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(3000)
    await page.setContent('<div id="root"></div>')
    await page.addScriptTag({ content: await result.outputs[0]!.text() })
    await page.getByRole("button", { name: groupA, exact: true }).waitFor()
    await scenario(page)
  } finally { await browser.close() }
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true })
const roles = (page: Page) => page.getByRole("combobox", { name: "参与方式", exact: true })
const instructions = (page: Page) => page.getByRole("textbox", { name: "群内职责", exact: true })
const organization = (page: Page) => page.getByRole("combobox", { name: "钉钉组织", exact: true })
const actions = (page: Page) => page.evaluate("window.calls.filter(request => request.action.kind !== 'list')")

browserTest("DingTalk duty rows reveal their group policy; pausing changes only the intended group", async () => {
  await withDuties(async page => {
    await button(page, groupA).click()
    expect(await instructions(page).inputValue()).toBe("跟踪失败并提醒负责人")
    expect(await actions(page)).toEqual([])
    await button(page, "暂停 " + groupA).click()
    await button(page, "恢复 " + groupA).waitFor()
    expect(await button(page, "暂停 " + groupB).getAttribute("aria-pressed")).toBe("true")
    expect(await actions(page)).toEqual([scoped({kind:"configure", twinId:"t1", groupId:"g1", expectedRevision:7, patch:{enabled:false}})])
    await button(page, "恢复 " + groupA).click()
    await button(page, "暂停 " + groupA).waitFor()
    expect(await actions(page)).toContainEqual(scoped({kind:"configure", twinId:"t1", groupId:"g1", expectedRevision:8, patch:{enabled:true}}))
  })
}, 15000)

browserTest("a stale group edit refuses replay until the owner sees the new configuration", async () => {
  await withDuties(async page => {
    await button(page, groupA).click()
    await instructions(page).fill("我的新职责")
    await page.evaluate("window.externalEdit()")
    await button(page, "保存群设置").click()
    await page.getByRole("alert").filter({hasText:"群设置已被更新"}).waitFor()
    expect(await button(page, "保存群设置").isDisabled()).toBe(true)
    expect(await actions(page)).toHaveLength(1)
    // Retry by fetching the canonical list. The original write must not replay on reload.
    await button(page, "刷新群列表").click()
    await button(page, "关闭").click()
    await button(page, groupA).click()
    expect(await instructions(page).inputValue()).toBe("同事已更新的职责")
    expect(await actions(page)).toHaveLength(1)
    await instructions(page).fill("共同确认后的职责")
    await button(page, "保存群设置").click()
    await page.waitForFunction("window.calls.filter(c=>c.action.kind==='configure').length === 2")
    expect((await actions(page) as unknown[])[1]).toEqual(scoped({kind:"configure", twinId:"t1", groupId:"g1", expectedRevision:8, patch:{instructions:"共同确认后的职责"}}))
  })
}, 15000)

browserTest("search and chat prefill never bind a group until a specific candidate is clicked", async () => {
  await withDuties(async page => {
    await page.evaluate("window.openAgent('alice',{nonce:1,query:'新项目'})")
    expect(await page.getByLabel("群名", {exact:true}).inputValue()).toBe("新项目")
    const add = button(page, "添加 " + groupC)
    await add.waitFor()
    expect(await actions(page)).toEqual([scoped({kind:"search",twinId:"t1",query:"新项目"})])
    await add.click()
    await button(page, groupC).waitFor()
    expect(await actions(page)).toEqual([scoped({kind:"search",twinId:"t1",query:"新项目"}), scoped({kind:"bind",twinId:"t1",candidateId:"candidate"})])
    await button(page, "恢复 " + groupC).waitFor()
    // A fresh binding inherits future trigger names even when it currently has none. Pin strict observation explicitly.
    await button(page, groupC).click()
    await roles(page).selectOption("observe")
    await button(page, "保存群设置").click()
    await page.waitForFunction("window.calls.some(c=>c.action.groupId==='new')")
    expect((await actions(page) as unknown[]).at(-1)).toEqual(scoped({
      kind:"configure", twinId:"t1", groupId:"new", expectedRevision:1, patch:{aliasOverride:[]},
    }))
  })
}, 15000)

browserTest("switching Agent while a group search is pending discards the previous candidates", async () => {
  await withDuties(async page => {
    await page.evaluate("window.delaySearch = true")
    await button(page, "添加群").click()
    await page.getByLabel("群名", {exact:true}).fill("同名群")
    await button(page, "搜索群").click()
    await page.waitForFunction("typeof window.releaseSearch === 'function'")
    await page.evaluate("window.openAgent('bob')")
    await button(page, "Bob 的工作群").waitFor()
    await page.evaluate("window.releaseSearch()")
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await button(page, groupA).count()).toBe(0)
    expect(await button(page, "添加 " + groupC).count()).toBe(0)
    expect(await actions(page)).toEqual([scoped({kind:"search",twinId:"t1",query:"同名群"})])
  })
}, 15000)

browserTest("an unsupported engine shows the reason and cannot start a group assignment", async () => {
  await withDuties(async page => {
    await page.evaluate("window.openAgent('unsupported')")
    await page.getByRole("alert").filter({hasText:"升级当前 VoxLoom 后再试。"}).waitFor()
    const add = button(page, "添加群")
    expect(await add.count() === 0 || await add.isDisabled()).toBe(true)
    expect(await button(page, groupA).count()).toBe(0)
    expect(await actions(page)).toEqual([])
  })
}, 15000)


browserTest("switching to observe-only removes every trigger without changing the group’s other grants", async () => {
  await withDuties(async page => {
    await button(page, groupA).click()
    await roles(page).selectOption("observe")
    await button(page, "保存群设置").click()
    await page.waitForFunction("window.calls.some(c=>c.action.kind==='configure')")
    expect(await actions(page)).toEqual([scoped({
      kind:"configure", twinId:"t1", groupId:"g1", expectedRevision:7,
      patch:{aliasOverride:[],defaultReceiver:false,monitorEnabled:false},
    })])
  })
}, 15000)


browserTest("an account change purges previous group data and fences a lookup already in flight", async () => {
  await withDuties(async page => {
    await page.evaluate("window.delaySearch = true")
    await page.evaluate("window.openAgent('alice',{nonce:1,query:'旧账号业务群'})")
    await page.waitForFunction("typeof window.releaseSearch === 'function'")
    await page.evaluate("window.accountChanged = true; window.openAgent('alice',undefined,1)")
    await page.getByRole("alert").filter({hasText:"账号已变更"}).waitFor()
    await page.evaluate("window.releaseSearch()")
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
    expect(await button(page, groupA).count()).toBe(0)
    expect(await button(page, groupB).count()).toBe(0)
    expect(await button(page, "添加 " + groupC).count()).toBe(0)
    expect(await page.getByLabel("群名", {exact:true}).count()).toBe(0)
    expect(await actions(page)).toEqual([scoped({kind:"search", twinId:"t1", query:"旧账号业务群"})])
  })
}, 15000)

browserTest("a multiple-group request searches the selected name without binding any other group", async () => {
  await withDuties(async page => {
    await page.evaluate("window.openAgent('alice',{nonce:1,query:'一组群',queries:['一组群','二组群']})")
    await button(page, "添加 " + groupC).waitFor()
    await button(page, "二组群").click()
    await button(page, "添加 " + groupC).waitFor()
    expect(await actions(page)).toEqual(["一组群","二组群"].map(query=>scoped({kind:"search",twinId:"t1",query})))
  })
}, 15000)

browserTest("DWS connection help stays in the Agent's sidebar and leaves the chat draft alone", async () => {
  await withDuties(async page => {
    await page.evaluate("window.openAgent('new',{nonce:1,query:'项目群'})")
    const input = page.getByLabel("Message", {exact: true})
    await input.fill("我的未发送草稿")
    await button(page, "查看组织连接说明").click()
    await page.getByText(/在「DWS 诊断与登录」查看当前引擎/).waitFor()
    expect(await input.inputValue()).toBe("我的未发送草稿")
    expect(await actions(page)).toEqual([])
    expect(await page.evaluate("window.sent")).toEqual([])
    await button(page, "创建值守分身").waitFor()
    await input.fill("")
    await page.evaluate("window.openAgent('bob')")
    await button(page, "Bob 的工作群").waitFor()
    expect(await input.inputValue()).toBe("")
    await page.evaluate("window.openAgent('new')")
    await button(page, "添加群").waitFor()
    expect(await input.inputValue()).toBe("")
  })
}, 15000)

browserTest("explicit quick fills never replay on Agent switching after clearing or sending", async () => {
  await withDuties(async page => {
    const input = page.getByLabel("Message", {exact: true})
    const prompt = "Create a routine for this Agent:"
    await button(page, "Create a routine…").click()
    expect(await input.inputValue()).toBe(prompt + " ")
    await input.fill("")
    await page.evaluate("window.openAgent('bob')")
    await button(page, "Bob 的工作群").waitFor()
    expect(await input.inputValue()).toBe("")
    await page.evaluate("window.openAgent('alice')")
    await button(page, groupA).waitFor()
    expect(await input.inputValue()).toBe("")
    await button(page, "Create a routine…").click()
    await button(page, "Send").click()
    expect(await page.evaluate("window.sent")).toEqual([{agentId:"alice",text:prompt}])
    expect(await input.inputValue()).toBe("")
    await page.evaluate("window.openAgent('bob')")
    await button(page, "Bob 的工作群").waitFor()
    expect(await input.inputValue()).toBe("")
  })
}, 15000)

browserTest("identically named DingTalk groups search and bind only through the explicitly named DWS profile", async () => {
  await withDuties(async page => {
    await page.evaluate("window.openAgent('profiles',{query:'同名业务群',nonce:1})")
    expect(await organization(page).inputValue()).toBe("")
    expect(await page.evaluate("Array.from(document.querySelectorAll('select')[0].options,o=>o.textContent)")).toEqual(["选择钉钉组织…","阿里巴巴","平头哥半导体"])
    expect(await page.evaluate("document.body.textContent.includes('张三')")).toBe(false)
    expect(await actions(page)).toEqual([])
    await page.evaluate("window.openAgent('profiles',{query:'同名业务群',profileHint:'平头哥半导体',nonce:2})")
    await button(page,"添加 同名业务群").click()
    expect(await actions(page)).toEqual([
      {botId:"engine",ownerAccountId:"owner",agentId:"profiles",action:{kind:"search",twinId:"slot-b-twin",query:"同名业务群"}},
      {botId:"engine",ownerAccountId:"owner",agentId:"profiles",action:{kind:"bind",twinId:"slot-b-twin",candidateId:"from-slot-b-twin"}}
    ])
  })
},15000)
browserTest("profile choice can create a new twin without changing other profiles or using an unverified identity", async () => {
  await withDuties(async page => {
    await page.evaluate("window.newProfile=true;window.openAgent('profiles',{query:'同名业务群',profileHint:'未知账号',nonce:1})")
    expect(await organization(page).inputValue()).toBe("")
    expect(await button(page,"创建值守分身").count()).toBe(0)
    await organization(page).selectOption("slot-b")
    await button(page,"创建值守分身").click()
    await button(page,"搜索群").waitFor()
    expect(await actions(page)).toEqual([{botId:"engine",ownerAccountId:"owner",agentId:"profiles",action:{kind:"create",profileId:"slot-b"}}])
  })
},15000)
browserTest("DWS organizations can be refreshed without opening the add-group form", async () => {
  await withDuties(async page => {
    await page.evaluate("window.openAgent('profiles')")
    await button(page, "添加群").waitFor()
    const before = await page.evaluate<number>("window.calls.filter(r=>r.agentId==='profiles' && r.action.kind==='list').length")
    await button(page, "刷新组织").click()
    await page.getByRole("status").filter({ hasText: "组织已刷新，2 个可选组织" }).waitFor()
    expect(await page.evaluate("window.calls.filter(r=>r.agentId==='profiles' && r.action.kind==='list').length")).toBe(before + 1)
    expect(await actions(page)).toEqual([])
  })
},15000)

browserTest("DWS recovery shows the real binary, opens the official authorization and refreshes after verification", async () => {
  await withDuties(async page => {
    await page.evaluate("window.openAgent('profiles')")
    await button(page,"DWS 诊断与登录").click()
    const installation = page.getByText("DWS 安装信息 · 1.0.52.1", {exact:true})
    await installation.waitFor()
    expect(await page.getByText("/engine/bin/dws", {exact:true}).isVisible()).toBe(false)
    await installation.click()
    await page.getByText("/engine/bin/dws", {exact:true}).waitFor()
    await button(page,"重新登录 平头哥半导体").click()
    const link = page.getByRole("link",{name:"在浏览器打开钉钉授权"})
    expect(await link.getAttribute("href")).toBe("https://login.dingtalk.com/oauth2/device/verify.htm?user_code=FIXTURE")
    await button(page,"检查授权结果").click()
    await page.getByText("已验证钉钉登录，组织列表已更新。", {exact:true}).waitFor()
    expect(await page.evaluate("window.calls.filter(r=>r.action.kind==='list' && r.action.refresh===true).length")).toBe(1)
  })
},15000)

browserTest("a refreshed DWS generation drops old candidates and does not automatically choose the replacement", async () => {
  await withDuties(async page => {
    await page.evaluate("window.delaySearch=true;window.openAgent('profiles',{query:'私有群名',profileHint:'平头哥半导体',nonce:1})")
    await page.waitForFunction("typeof window.releaseSearch==='function'")
    await page.evaluate("window.rotateProfile=true")
    await button(page, "刷新组织").click()
    await page.waitForFunction("document.body.textContent.includes('组织或其授权已变化')")
    await page.evaluate("window.releaseSearch()")
    expect(await organization(page).inputValue()).toBe("")
    expect(await button(page,"添加 同名业务群").count()).toBe(0)
    expect(await actions(page)).toHaveLength(1)
  })
},15000)
browserTest("legacy single-account duties never run a lookup claiming to use a named profile", async () => {
  await withDuties(async page => {
    await page.evaluate("window.openAgent('alice',{query:'同名业务群',profileHint:'平头哥半导体',nonce:1})")
    await page.waitForFunction("document.body.textContent.includes('无法核实')")
    expect(await button(page,"搜索群").count()).toBe(0)
    expect(await actions(page)).toEqual([])
  })
},15000)

browserTest("cross-profile chat chips fence late candidates, even for two groups with the same name", async () => {
  await withDuties(async page => {
    await page.evaluate("window.delaySearch=true;window.openAgent('profiles',{query:'同名业务群',profileHint:'阿里巴巴',nonce:1,targets:[{query:'同名业务群',profileHint:'阿里巴巴'},{query:'同名业务群',profileHint:'平头哥半导体'}]})")
    await page.waitForFunction("typeof window.releaseSearch==='function'")
    await page.evaluate("window.delaySearch=false")
    await button(page,"平头哥半导体 · 同名业务群").click()
    await button(page,"添加 同名业务群").waitFor()
    await page.evaluate("window.releaseSearch()")
    await button(page,"添加 同名业务群").click()
    expect((await actions(page) as Array<{action:unknown}>).map(r=>r.action)).toEqual([
      {kind:"search",twinId:"slot-a-twin",query:"同名业务群"},
      {kind:"search",twinId:"slot-b-twin",query:"同名业务群"},
      {kind:"bind",twinId:"slot-b-twin",candidateId:"from-slot-b-twin"}
    ])
  })
},15000)


browserTest("a partial or failed DWS search never claims that the selected organization has no matching groups", async () => {
  await withDuties(async page => {
    for (const [i, result] of ["partial", "denied", "empty"].entries()) {
      await page.evaluate(`window.searchOutcome='${result}';window.openAgent('profiles',{query:'测试群',profileHint:'阿里巴巴',nonce:${i+1}})`)
      const expected = result === "partial" ? "无法确定是否有匹配的群" : result === "denied" ? "钉钉本次搜索失败" : "搜索完成，没有匹配的群"
      await page.waitForFunction(`document.body.textContent.includes(${JSON.stringify(expected)})`)
      expect(await page.evaluate("document.body.textContent.includes('搜索完成，没有匹配的群')")).toBe(result === "empty")
    }
  })
},15000)

browserTest("partial organization discovery labels the directory, preserves verified organizations and cannot reroute to the sole visible option", async () => {
  await withDuties(async page => {
    await page.evaluate("window.partialCatalog=true;window.openAgent('profiles',{query:'同名业务群',nonce:1})")
    await page.getByText("引擎未返回完整的组织验证结果，请诊断后刷新。", {exact:true}).waitFor()
    await page.getByText("1 个可搜索组织", {exact:true}).waitFor()
    expect(await actions(page)).toEqual([])
    expect(await organization(page).inputValue()).toBe("")
    await page.evaluate("window.openAgent('profiles',{query:'同名业务群',profileHint:'平头哥半导体',nonce:2})")
    await page.waitForFunction("document.body.textContent.includes('无法核实指定的组织')")
    expect(await actions(page)).toEqual([])
    await organization(page).selectOption("slot-a")
    await button(page,"搜索群").click()
    await button(page,"添加 同名业务群").waitFor()
    expect((await actions(page) as Array<{action:unknown}>).map(r=>r.action)).toEqual([{kind:"search",twinId:"slot-a-twin",query:"同名业务群"}])
  })
},15000)

browserTest("an entirely unverified partial directory has no usable organization, with a distinct recovery message", async () => {
  await withDuties(async page => {
    await page.evaluate("window.emptyPartial=true;window.openAgent('profiles',{query:'同名业务群',nonce:1})")
    await page.getByText("引擎未返回完整的组织验证结果，请诊断后刷新。", {exact:true}).waitFor()
    await page.getByText("0 个可搜索组织", {exact:true}).waitFor()
    expect(await button(page,"搜索群").count()).toBe(0)
    expect(await actions(page)).toEqual([])
  })
},15000)
browserTest("historical unnamed organization is excluded from the chooser while its existing groups remain manageable", async () => {
  await withDuties(async page => {
    await page.evaluate("window.unnamedOrganization=true;window.openAgent('profiles',{query:'同名业务群',nonce:1})")
    await page.waitForFunction("document.body.textContent.includes('部分历史连接没有已验证的组织名')")
    await organization(page).waitFor() // drawn after the notice
    expect(await page.evaluate("Array.from(document.querySelectorAll('select')[0].options,o=>o.textContent)")).toEqual(["暂未能验证组织"])
    await page.evaluate("window.openAgent('profiles',{query:'同名业务群',profileHint:'组织名待确认',nonce:2})")
    await page.waitForFunction("document.body.textContent.includes('无法核实指定的组织')")
    expect(await button(page,"搜索群").count()).toBe(0)
    expect(await actions(page)).toEqual([])
    await button(page,"同名业务群").click()
    await instructions(page).waitFor()
  })
},15000)

browserTest("two locally listed organizations remain visible with per-organization offline and CLI response diagnostics",async()=>{
  await withDuties(async page=>{
    await page.evaluate("window.emptyPartial=true;window.orgFailures=[{label:'平头哥半导体',reason:'network'},{label:'阿里巴巴',reason:'unexpected_response'}];window.openAgent('profiles',{nonce:1,profileHint:'平头哥半导体',query:'同名业务群'})")
    const diag=page.getByRole("group",{name:"暂不可搜索的钉钉组织"})
    await diag.waitFor()
    expect(await diag.getByRole("listitem").allTextContents()).toEqual(["平头哥半导体网络异常", "阿里巴巴响应异常"])
    expect(await page.evaluate("Array.from(document.querySelectorAll('optgroup[disabled] option'),o=>[o.textContent,o.disabled])")).toEqual([["平头哥半导体",true],["阿里巴巴",true]])
    expect(await page.evaluate("document.body.textContent.includes('重新登录')")).toBe(false)
    expect(await button(page,"创建值守分身").count()).toBe(0)
    expect(await button(page,"搜索群").count()).toBe(0)
    expect(await actions(page)).toEqual([])
  })
},15000)

browserTest("one confirmed expired login provides targeted recovery while the other local organization remains searchable",async()=>{
  await withDuties(async page=>{
    await page.addStyleTag({content: await Bun.file(new URL("../src/renderer/styles.css", import.meta.url)).text()})
    await page.locator(".conversation-sidebar").evaluate(element => { element.style.width = "292px" })
    await page.evaluate("window.partialCatalog=true;window.orgFailures=[{label:'平头哥半导体',reason:'session_expired'}];window.openAgent('profiles',{nonce:1,profileHint:'阿里巴巴',query:'同名业务群'})")
    await button(page,"添加 同名业务群").waitFor()
    const unavailable = page.getByRole("group", {name:"暂不可搜索的钉钉组织"})
    expect(await unavailable.getByRole("listitem").allTextContents()).toEqual(["平头哥半导体登录已过期"])
    expect((await actions(page) as Array<{action:unknown}>).map(c=>c.action)).toEqual([{kind:"search",twinId:"slot-a-twin",query:"同名业务群"}])
    await button(page, "DWS 诊断与登录").click()
    await button(page, "重新登录 平头哥半导体").waitFor()
    expect(await unavailable.count()).toBe(0)
    const verification = page.getByRole("group", {name:"组织验证"})
    expect(await verification.evaluate(element => element.scrollWidth)).toBe(await verification.evaluate(element => element.clientWidth))
  })
},15000)
