import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { AgentControlsSection, PeopleList } from "../src/renderer/components/GroupPeopleSection.tsx"
import { GroupDraftRow } from "../src/renderer/components/GroupDraftRow.tsx"
import { InviteDialogView } from "../src/renderer/components/InviteDialog.tsx"
import { JoinConsentCard } from "../src/renderer/components/JoinGroupDialog.tsx"
import type { AgentControlsState, GroupPersonView, JoinPreviewView } from "../src/shared/group-people.ts"
import { NO_PUBLIC_ORIGIN } from "../src/shared/group-people.ts"
import { turnOutcomeText, waitingText } from "../src/shared/groups.ts"

const ME = { ownerAccountId: "me", agentId: "a1" }
const preview: JoinPreviewView = {
  handle: "handle1234567", botId: "voxloom",
  group: { name: "Team", routing: "mention_only", memory: "stays_here", history: "from_join", files: { maxFileBytes: 10 * 1024 * 1024, quotaBytes: 1024 ** 3, retention: "30d" }, peopleCount: 2, agentCount: 3 },
  invitedBy: { name: "Alice", handle: "alice", fingerprint: "aabb:ccdd:eeff:0011" }, home: { fingerprint: "aabb:ccdd:eeff:0011" },
  people: [{ name: "Alice", handle: "alice", role: "admin", fingerprint: null, agents: [{ name: "Scout", handle: "scout", kind: "local" }] }],
  expiresAt: 1, note: null, standing: "", alreadyMember: false, privateAddress: false,
  engines: [{ botId: "voxloom", name: "this computer", local: true, ready: true, myAgents: [{ agent: ME, name: "Mine" }] }],
}
const person = (over: Partial<GroupPersonView>): GroupPersonView => ({ handle: "pabcdefghijklmn", name: "Bob", role: "member", you: false, presence: "away", agents: [], ...over })
const noop = () => undefined

describe("consent card", () => {
  const html = renderToStaticMarkup(<JoinConsentCard preview={preview} choice={{ botId: "voxloom", agents: [], justMe: false }} busy={false} error={null} onChoice={noop} onAccept={noop} onDecline={noop} onClose={noop} />)
  test("says who invites with the fingerprint, the policies, and what the Agent does", () => {
    for (const text of ["Alice", "aabb:ccdd:eeff:0011", "Scout", "stay", "30 days", "not shared with new members", "Your Agent will run on your model when mentioned", "Just me", "Mine", "Decline the invitation"]) expect(html).toContain(text)
  })
  test("Join is disabled until an Agent or Just me is chosen", () => {
    expect(html).toMatch(/<button[^>]*disabled[^>]*>Join the group/u)
    const chosen = renderToStaticMarkup(<JoinConsentCard preview={preview} choice={{ botId: "voxloom", agents: [ME], justMe: false }} busy={false} error={null} onChoice={noop} onAccept={noop} onDecline={noop} onClose={noop} />)
    expect(chosen).not.toMatch(/<button[^>]*disabled[^>]*>Join the group/u)
  })
})

describe("people", () => {
  const people = [person({ handle: "pme00000000000", name: "Me", you: true, role: "admin", presence: "online", agents: [{ agent: ME, name: "Mine", qca: false }] }), person({ agents: [{ agent: { ownerAccountId: "bob", agentId: "b1" }, name: "Bobs", qca: false }] })]
  test("grouped by person with role chips, presence and (you); admins get role and remove for others only", () => {
    const html = renderToStaticMarkup(<PeopleList people={people} myRole="admin" busy={false} blocked={null} onRole={noop} onRemovePerson={noop} onRemoveMine={noop} />)
    expect(html).toContain("(you)"); expect(html).toContain("admin"); expect(html).toContain('aria-label="online"'); expect(html).toContain('aria-label="away"')
    expect(html).toContain('aria-label="Remove Bob"'); expect(html).not.toContain('aria-label="Remove Me"'); expect(html).toContain("Make admin")
  })
  test("a member sees no administration; a blocked admin sees why", () => {
    expect(renderToStaticMarkup(<PeopleList people={people} myRole="member" busy={false} blocked={null} onRole={noop} onRemovePerson={noop} onRemoveMine={noop} />)).not.toContain("Remove Bob")
    expect(renderToStaticMarkup(<PeopleList people={people} myRole="admin" busy={false} blocked="Only a copy here." onRole={noop} onRemovePerson={noop} onRemoveMine={noop} />)).toContain("Only a copy here.")
  })
})

describe("controls, drafts, invite, words", () => {
  const state: AgentControlsState = { controls: { reply: "ask_me", muted: true, dailyRuns: 100, dailyRunsFromOthers: 40, files: "images_only" }, defaults: { reply: "automatic", muted: false, dailyRuns: 100, dailyRunsFromOthers: 40, files: "images_only" }, usedToday: { runs: 3, runsFromOthers: 1 } }
  test("controls show the five settings and the multi-person defaults", () => {
    const html = renderToStaticMarkup(<AgentControlsSection agentName="Mine" state={state} busy={false} error={null} onChange={noop} />)
    for (const text of ["Ask me first", "Mute here", "Runs a day", "from other people", "Images only", "up to 100 runs a day", "Used today: 3"]) expect(html).toContain(text)
  })
  test("the draft row shows the text with Approve and Reject", () => {
    const html = renderToStaticMarkup(<GroupDraftRow name="Mine" draft={{ agent: ME, grantSeq: 3, text: "Hello there", createdAt: 1 }} busy={false} error={null} onDecide={noop} />)
    expect(html).toContain("Mine drafted a reply"); expect(html).toContain("Hello there"); expect(html).toContain("Approve"); expect(html).toContain("Reject")
  })
  test("invite dialog without a public origin says what to turn on; a ready code shows a fingerprint, never a code", () => {
    const no = renderToStaticMarkup(<InviteDialogView outcome={{ status: "no_public_origin", reason: NO_PUBLIC_ORIGIN }} invitations={[]} expiry={7} note="" busy={false} feedback={null} onExpiry={noop} onNote={noop} onCreate={noop} onCopy={noop} onRevoke={noop} onClose={noop} />)
    expect(no).toContain("Share Agents over A2A")
    const ready = renderToStaticMarkup(<InviteDialogView outcome={{ status: "ready", handle: "h", fingerprint: "aaaa:bbbb:cccc:dddd", invitationId: "i", expiresAt: 1 }} invitations={[{ invitationId: "i", state: "open", expiresAt: 1, note: null, byYou: true }]} expiry={7} note="" busy={false} feedback={null} onExpiry={noop} onNote={noop} onCreate={noop} onCopy={noop} onRevoke={noop} onClose={noop} />)
    expect(ready).toContain("aaaa:bbbb:cccc:dddd"); expect(ready).toContain("Copy the invitation"); expect(ready).toContain("Revoke"); expect(ready).not.toContain("vxgi1")
  })
  test("outcomes and waits of other people are words", () => {
    expect(turnOutcomeText("Bobs", "unavailable", "owner_offline")).toContain("owner is offline")
    expect(turnOutcomeText("Bobs", "unavailable", "muted")).toContain("muted")
    expect(turnOutcomeText("Bobs", "unavailable", "budget_used_up")).toContain("daily limit")
    expect(turnOutcomeText("Bobs", "cancelled", "draft_rejected")).toContain("did not send the drafted reply")
    expect(waitingText("Bobs", "approval", true, "Bob")).toBe("Bobs is waiting for Bob")
    expect(waitingText("Mine", "draft")).toContain("drafted a reply")
  })
})

import { PinProposalRow } from "../src/renderer/components/GroupPins.tsx"
import { GroupRail } from "../src/renderer/components/GroupRail.tsx"
import { isQuiet, QUIET_MS, QUIET_WORDS } from "../src/renderer/hooks/use-quiet.ts"
import { PIN_SELF_CONFIRM_WORDS, pinSelfConfirmReason } from "../src/shared/group-people.ts"

describe("G5 follow-ups", () => {
  const detail = (role: "admin" | "member", multi: boolean) => ({ people: { multiPerson: multi, myRole: role }, members: [{ kind: "agent", agent: ME, mine: true }, { kind: "agent", agent: { ownerAccountId: "bob", agentId: "b1" }, mine: false }] })
  test("pin_self_confirm: only in a group of several people, only for my own Agent's proposal, never for an admin", () => {
    expect(pinSelfConfirmReason(detail("member", true), ME)).toBe(PIN_SELF_CONFIRM_WORDS)
    expect(pinSelfConfirmReason(detail("member", true), { ownerAccountId: "bob", agentId: "b1" })).toBeNull()
    expect(pinSelfConfirmReason(detail("admin", true), ME)).toBeNull()
    expect(pinSelfConfirmReason(detail("member", false), ME)).toBeNull()
  })
  test("the Confirm button is disabled with the reason in words; Reject stays available", () => {
    const html = renderToStaticMarkup(<PinProposalRow pinId="p1" agentName="Mine" text="Use tabs" sources={0} busy={false} onDecide={noop} confirmBlock={PIN_SELF_CONFIRM_WORDS} />)
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Confirm/u); expect(html).toContain(PIN_SELF_CONFIRM_WORDS); expect(html).not.toMatch(/<button[^>]*disabled[^>]*>Reject/u)
    expect(renderToStaticMarkup(<PinProposalRow pinId="p1" agentName="Mine" text="Use tabs" sources={0} busy={false} onDecide={noop} />)).not.toMatch(/<button[^>]*disabled[^>]*>Confirm/u)
  })
  test("a group row that is not open shows a draft badge when a draft of my Agent is held", () => {
    const row = { groupId: "G0000000000000000000000001", botId: "voxloom", name: "Crew", place: { homeBotId: "voxloom", homeName: "This computer", viaHome: true, away: false, reason: null, since: null, legacy: false }, unread: 0, readSeq: 0, headSeq: 1, lastMessage: null, memberCount: 2, agentCount: 1, routing: { policy: "mention_only" }, lastActivityAt: 1 }
    const list = { status: "ok", rows: [row], error: null } as never
    const bots = [{ id: "voxloom", kind: "voxloom", name: "VoxLoom", capabilities: { groups: true } }] as never
    expect(renderToStaticMarkup(<GroupRail bots={bots} list={list} selectedGroupId={null} onSelect={noop} onNew={noop} held={{ [row.groupId]: 1 }} />)).toContain("drafted reply waiting for you")
    expect(renderToStaticMarkup(<GroupRail bots={bots} list={list} selectedGroupId={row.groupId} onSelect={noop} onNew={noop} held={{ [row.groupId]: 1 }} />)).not.toContain("group-draft-badge")
    expect(renderToStaticMarkup(<GroupRail bots={bots} list={list} selectedGroupId={null} onSelect={noop} onNew={noop} />)).not.toContain("group-draft-badge")
  })
  test("a run quiet for 60 s is said so, in words, presentation only", () => {
    expect(isQuiet(0, QUIET_MS - 1, true)).toBe(false)
    expect(isQuiet(0, QUIET_MS, true)).toBe(true)
    expect(isQuiet(0, QUIET_MS * 5, false)).toBe(false)
    expect(QUIET_WORDS).toContain("Still waiting for the model…"); expect(QUIET_WORDS).toContain("Stop")
  })
})
