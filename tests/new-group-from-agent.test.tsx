// Starting a group from an Agent's own chat: where it lives, whether it can be offered (and why not), the pre-picked dialog, and the buttons.
import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { NOT_OWNER_TEXT } from "../src/shared/groups.ts"
import type { AgentView, BotView } from "../src/shared/model.ts"
import { AgentActions } from "../src/renderer/components/AgentActions.tsx"
import { ConversationHeader } from "../src/renderer/components/ConversationHeader.tsx"
import { NewGroupDialogView } from "../src/renderer/components/NewGroupDialog.tsx"
import { agentChoices, canCreate, createPayload, defaultGroupHost, machinesFrom, newGroupDialog, newGroupReducer, startFromAgent, withHost } from "../src/renderer/state/new-group.ts"

const noop = () => undefined
const agent = (extra: Partial<AgentView> = {}): AgentView => ({ ref: "o/a1", ownerAccountId: "o", agentId: "a1", name: "Builder", enabled: true, owned: true, callable: true, kind: "local", ...extra })
const bot = (extra: Partial<BotView> = {}): BotView => ({ id: "voxloom", kind: "voxloom", name: "VoxLoom", removable: false, hasKey: false, capabilities: { groups: true } as BotView["capabilities"], ...extra })
const server = bot({ id: "srv", name: "devbox", server: "devbox" })

describe("startFromAgent", () => {
  test("nothing for what is not a VoxLoom Agent: no button", () => {
    expect(startFromAgent([bot()], bot({ kind: "a2a" }), agent())).toBeNull()
    expect(startFromAgent([bot()], null, agent())).toBeNull()
    expect(startFromAgent([bot()], bot(), null)).toBeNull()
  })

  test("the group lives on the Agent's engine when it can host groups, else on the default host", () => {
    expect(startFromAgent([bot(), server], server, agent())).toMatchObject({ host: { id: "srv" }, availability: { kind: "enabled" } })
    const noGroups = bot({ id: "old", name: "old", server: "old", capabilities: { groups: false } as BotView["capabilities"] })
    expect(startFromAgent([bot(), noGroups], noGroups, agent())).toMatchObject({ host: { id: "voxloom" }, availability: { kind: "enabled" } })
    expect(defaultGroupHost([server, bot()])?.id).toBe("voxloom")
    expect(defaultGroupHost([server])?.id).toBe("srv")
    expect(defaultGroupHost([])).toBeUndefined()
  })

  test("disabled with the reason, never hidden: no engine with groups, a foreign, a disabled or an A2A Agent", () => {
    const none = bot({ capabilities: { groups: false } as BotView["capabilities"] })
    expect(startFromAgent([none], none, agent())?.availability).toEqual({ kind: "disabled", reason: expect.stringContaining("no group chat") })
    expect(startFromAgent([bot()], bot(), agent({ owned: false }))?.availability).toEqual({ kind: "disabled", reason: NOT_OWNER_TEXT })
    expect(startFromAgent([bot()], bot(), agent({ kind: "a2a", owned: false }))?.availability).toEqual({ kind: "disabled", reason: NOT_OWNER_TEXT })
    expect(startFromAgent([bot()], bot(), agent({ enabled: false }))?.availability).toEqual({ kind: "disabled", reason: "Disabled" })
    expect(startFromAgent([bot()], bot(), agent({ callable: false, callableReason: "No model yet" }))?.availability).toEqual({ kind: "disabled", reason: "No model yet" })
  })

  test("the reasons are the ones agentChoices gives the same Agent in the dialog", () => {
    for (const extra of [{ owned: false }, { kind: "a2a" as const, owned: false }, { kind: "a2a" as const }, { enabled: false }]) {
      const row = agentChoices([agent(extra)], [bot()], "voxloom")[0]!
      expect(startFromAgent([bot()], bot(), agent(extra))?.availability).toEqual({ kind: "disabled", reason: row.disabled! })
    }
  })
})

describe("the dialog with a pre-picked Agent", () => {
  const dialog = newGroupDialog("voxloom", ["o/a1"])
  const choices = agentChoices([agent()], [bot()], "voxloom")

  test("opens with that Agent picked and the name empty, so Create waits for a name", () => {
    expect(dialog).toMatchObject({ botId: "voxloom", name: "", picked: ["o/a1"] })
    expect(newGroupDialog("voxloom").picked).toEqual([])
    expect(canCreate(dialog)).toBe(false)
    expect(canCreate(newGroupReducer(dialog, { type: "name", value: "Crew" }))).toBe(true)
    expect(createPayload(newGroupReducer(dialog, { type: "name", value: "Crew" }), choices)?.agents).toEqual([{ ownerAccountId: "o", agentId: "a1" }])
  })

  const view = (d: typeof dialog, list: typeof choices | null) => renderToStaticMarkup(createElement(NewGroupDialogView, { dialog: d, dispatch: noop, choices: list, agentsError: null, hosts: machinesFrom([bot()], null), onHost: noop, onCreate: noop, onClose: noop }))

  test("the Agent shows checked once the choices are read; while they are being read nothing is called unavailable", () => {
    expect(view(dialog, choices)).toMatch(/<input type="checkbox" checked=""/u)
    expect(view(dialog, choices)).not.toContain("no longer available")
    expect(view(dialog, null)).not.toContain("no longer available")
    expect(view(dialog, null)).toContain("Reading your Agents")
  })

  test("an Agent that turns out not to be pickable gets the 'no longer available' note and its removal", () => {
    const disabled = agentChoices([agent({ enabled: false })], [bot()], "voxloom")
    const html = view(dialog, disabled)
    expect(html).toContain("A selected Agent is no longer available")
    expect(html).toContain("Remove unavailable selections")
    // Removing it leaves nothing picked.
    expect(newGroupReducer(dialog, { type: "toggle", key: "o/a1", on: false }).picked).toEqual([])
    // An Agent that is not in the choices at all is the same.
    expect(view(dialog, [])).toContain("no longer available")
  })

  test("changing 'Lives on' resets the pick, as before", () => {
    const moved = withHost(newGroupReducer(dialog, { type: "name", value: "Crew" }), "srv")
    expect(moved).toMatchObject({ botId: "srv", picked: [], name: "Crew", facilitator: null })
  })
})

describe("the buttons", () => {
  test("the header button is named after the Agent; enabled, or disabled with the reason as its title", () => {
    const on = renderToStaticMarkup(createElement(ConversationHeader, { agentName: "Builder", newGroup: { agentName: "Builder", disabled: null, onOpen: noop } }))
    expect(on).toContain('aria-label="New group with Builder"')
    expect(on).not.toMatch(/aria-label="New group with Builder"[^>]*disabled/u)
    const off = renderToStaticMarkup(createElement(ConversationHeader, { agentName: "Builder", newGroup: { agentName: "Builder", disabled: "Disabled", onOpen: noop } }))
    expect(off).toMatch(/aria-label="New group with Builder" disabled="" title="Disabled"/u)
    expect(renderToStaticMarkup(createElement(ConversationHeader, { agentName: "Builder" }))).not.toContain("New group")
  })

  test("the Agent's actions menu offers 'New group with this Agent…' and shows the reason when it cannot", () => {
    const on = renderToStaticMarkup(createElement(AgentActions, { name: "Builder", newGroup: { disabled: null, onOpen: noop } }))
    expect(on).toContain("New group with this Agent…")
    const off = renderToStaticMarkup(createElement(AgentActions, { name: "Builder", newGroup: { disabled: NOT_OWNER_TEXT, onOpen: noop } }))
    expect(off).toMatch(/<button type="button" disabled=""[^>]*>New group with this Agent…/u)
    expect(off).toContain(NOT_OWNER_TEXT.replaceAll("'", "&#x27;"))
    expect(renderToStaticMarkup(createElement(AgentActions, { name: "Builder" }))).toBe("")
  })
})
