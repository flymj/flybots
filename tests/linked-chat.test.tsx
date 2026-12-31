import { test, expect } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { activeLinkedTasks, linkedAgents, linkedHistory, linkedGate, linkedStatus, LinkedSubmissions } from "../src/renderer/state/linked-chat.ts"
import { ComposerDraft } from "../src/renderer/state/composer-drafts.ts"
import { LinkedConversation } from "../src/renderer/components/LinkedConversation.tsx"
import type { Snapshot, Task, Contact } from "../vendor/pm-link/contracts.ts"

const contact: Contact = { id:"agent", direction:"out", state:"active", name:"Orchid", fingerprint:"abc" }
const task = (id:string, state:Task["state"], contactId = contact.id): Task => ({
  id, state, contactId, direction:"out", revision:1, contextId:"ctx-"+id,
  messages:[{messageId:"user-"+id,author:"requester",text:"hello "+id},{messageId:"agent-"+id,author:"owner",text:"reply "+id}],
})
const snapshot: Snapshot = {
  role:"flybots", fingerprint:"local", binding:null, connection:"online",network:{mode:"auto"},
  contacts:[{...contact,id:"pending",state:"pending"},{...contact,id:"revoked",state:"revoked"},
    {...contact,id:"other",direction:"in"}, contact],
  tasks:[task("recent","input"),task("not-ours","working","other"),{...task("inbound","working"),direction:"in"},task("first","completed")],
}
function chat(s:Snapshot) {
  return renderToStaticMarkup(<LinkedConversation id={contact.id} draftFor={() => new ComposerDraft()} manage={() => {}}
    links={{snapshot:s, contacts:linkedAgents(s), submissions:new LinkedSubmissions(), error:null, call:async () => s}} />)
}
test("existing outbound PM contacts use the regular agent composer with local history even offline", () => {
  expect(linkedAgents(snapshot).map(c => c.id)).toEqual(["agent","pending"])
  const html = chat({...snapshot, connection:"off"})
  expect(html).toContain("Message Orchid")
  expect(html).toContain("reply recent")
  expect(html.indexOf("hello first")).toBeLessThan(html.indexOf("hello recent"))
  for (const leak of ["New request","not-ours","inbound","ctx-"]) expect(html).not.toContain(leak)
})
test("pending and revoked links are read-only, legacy parallel tasks require an explicit selection", () => {
  for(const state of ["pending","revoked"] as const) expect(linkedGate({...contact,state}).enabled).toBeFalse()
  const html = chat({...snapshot,tasks:[task("one","input"),task("two","input")]})
  expect(html).toContain("请选择")
  expect(html).toMatch(/textarea[^>]*disabled/)
})
test("input continues the exact task, pending delivery locks it, final answer releases the composer", () => {
  const [active] = activeLinkedTasks(linkedHistory(snapshot,contact.id))
  expect(active?.id).toBe("recent")
  expect(linkedGate(contact,active).enabled).toBeTrue()
  expect(linkedGate(contact,{...active!,delivery:"pending"}).enabled).toBeFalse()
  expect(linkedStatus(task("recent","completed"))).toBeNull()
  expect(linkedGate(contact).enabled).toBeTrue()
})
test("lost send response reuses its id only within the same contact and task", () => {
  const queue = new LinkedSubmissions()
  const first = queue.prepare("c","t","yes")
  expect(queue.prepare("c","t","yes").command).toEqual(first.command)
  expect(queue.prepare("d","t","yes").command.messageId).not.toBe(first.command.messageId)
  expect(queue.prepare("c",undefined,"yes").command).not.toHaveProperty("taskId")
  first.accepted()
  expect(queue.prepare("c","t","yes").command.messageId).not.toBe(first.command.messageId)
})

import { workspacePmChat } from "../src/main/pm-chat.ts"
import { CHANNELS, CHANNEL_SURFACES, parsers } from "../src/shared/ipc.ts"
test("QCA workspace has a narrow conversation bridge, no sharing controls", async () => {
  const channel = CHANNELS.a2aShellPmChat
  expect(CHANNEL_SURFACES[channel]).toEqual(["qca"])
  for (const invalid of [
    {op:"list",key:"no"}, {op:"grant",contactId:"agent"}, {op:"export"}, {op:"cancel",contactId:"agent"},
    {op:"send",contactId:"agent",text:"no submission"},{op:"open",contactId:"../other"},
  ]) expect(() => parsers[channel](invalid)).toThrow()
  const calls: unknown[] = []
  const call = async (cmd: unknown) => { calls.push(cmd); return snapshot }
  const chat = await workspacePmChat(call, parsers[channel]({op:"open", contactId:"agent"}))
  expect(chat.conversation?.threads.map(t => t.state)).toEqual(["INPUT_REQUIRED","COMPLETED"])
  expect(chat.contacts.some(c => c.id === "other")).toBeFalse()
  expect(JSON.stringify(chat)).not.toContain("not-ours")
  await expect(workspacePmChat(call,{op:"cancel",contactId:"agent",threadId:"not-ours"})).rejects.toThrow()
  await expect(workspacePmChat(call,{op:"send",contactId:"pending",submission:"no",text:"no"})).rejects.toThrow()
  expect(calls).toEqual([{op:"status"},{op:"status"},{op:"status"}])
  await workspacePmChat(call,parsers[channel]({op:"send",contactId:"agent",threadId:"recent",submission:"reply",text:"yes"}))
  expect(calls.at(-1)).toEqual({op:"send",contactId:"agent",taskId:"recent",messageId:"reply",text:"yes"})
})

import { PmHubConversation } from "../src/renderer/components/PmHubConversation.tsx"
test("hub: PM peers render via PmHubConversation without falling back to 未找到这个 Agent", () => {
  const html = renderToStaticMarkup(
    <PmHubConversation
      contactId="hub:pm_phone"
      pmHubState={{
        loggedIn: true,
        serverUrl: "https://voxloom.cloud.run",
        username: "alice",
        connected: true,
        selfPmId: "pm_mac",
        selfName: "Mac",
        pms: [{
          pmId: "pm_phone",
          username: "alice",
          name: "iPhone (Flybots)",
          clientKind: "flybots",
          hostname: "flyclaw.local",
          publicKey: "pub",
          endpoints: [],
          online: false,
          updatedAt: 1,
        }],
      }}
      draft={new ComposerDraft()}
      manage={() => {}}
    />,
  )
  expect(html).not.toContain("未找到这个 Agent")
  expect(html).toContain("iPhone (Flybots)")
  expect(html).toContain("离线")
})
