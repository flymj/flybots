import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { AddContactDialogView, AddFriendDialog, ContactsListView, ContactThreads, ShareCardDialogView } from "../src/renderer/components/ContactsPanel.tsx"
import { InviteDialogView } from "../src/renderer/components/InviteDialog.tsx"
import { NetworkPage } from "../src/renderer/components/NetworkPage.tsx"
import type { ContactGroupInviteRowView, ContactRowView, ContactsView } from "../src/shared/contacts.ts"
import { NO_FRIEND_PLACE, type FriendRequestRow, type FriendsView } from "../src/shared/friends.ts"
import type { AgentView } from "../src/shared/model.ts"

const contact = (id: string, name: string, state: ContactRowView["state"] = "active"): ContactRowView => ({
  contactId: id,
  state,
  name,
  fingerprint: "abcd:ef01:2345:6789",
  note: null,
  endedBy: null,
  noticePending: false,
  updatedAt: 100,
})

const localAgent = (id: string, name: string): AgentView => ({
  ref: `acct-1/${id}`,
  ownerAccountId: "acct-1",
  agentId: id,
  name,
  enabled: true,
  owned: true,
  kind: "local",
  callable: true,
})

describe("Flybots Contacts DM + C2 + C3 + C4 UI", () => {
  test("ContactsListView keeps people, private chat and invitations visible before technical details", () => {
    const view: ContactsView = {
      supported: true,
      reason: null,
      homeBotId: "voxloom",
      yourFingerprint: "1111:2222:3333:4444",
      relay: { configured: true, connected: true },
      contacts: [contact("ct_0000000000000000000001", "Bob")],
    }
    const invites: ContactGroupInviteRowView[] = [
      {
        inviteId: "cgi_0123456789abcdef",
        contactId: "ct_0000000000000000000001",
        contactName: "Bob",
        contactFingerprint: "abcd:ef01:2345:6789",
        direction: "in",
        kind: "group",
        groupId: "grp_1",
        groupName: "Design Review",
        note: "Come join",
        state: "pending",
        expiresAt: Date.now() + 86_400_000,
        createdAt: 10,
        updatedAt: 10,
      },
      {
        inviteId: "cgi_fedcba9876543210",
        contactId: "ct_0000000000000000000001",
        contactName: "Bob",
        contactFingerprint: "abcd:ef01:2345:6789",
        direction: "out",
        kind: "group",
        groupId: "grp_2",
        groupName: "Infra Ops",
        note: null,
        state: "pending",
        expiresAt: Date.now() + 86_400_000,
        createdAt: 10,
        updatedAt: 10,
      },
    ]
    const html = renderToStaticMarkup(
      <ContactsListView
        view={view}
        busy={false}
        feedback={null}
        groupInvites={invites}
        localAgents={[localAgent("sla", "SLA助手")]}
        onShare={() => undefined}
        onAdd={() => undefined}
        onSync={() => undefined}
        onAccept={() => undefined}
        onDecline={() => undefined}
        onRemove={() => undefined}
        onChat={() => undefined}
        onAcceptGroupInvite={() => undefined}
        onDeclineGroupInvite={() => undefined}
      />,
    )
    // What waits for an answer opens first; the friend is a row next to it, with the private chat, once nothing waits.
    expect(html).toContain("加入群聊")
    const friend = renderToStaticMarkup(<ContactsListView {...actions} view={view} busy={false} feedback={null} onChat={noop} />)
    expect(friend).toContain("与 Bob 私聊")
    expect(friend).toContain("对方的 Agent")
    expect(friend).toContain("我的授权")
    expect(friend).toContain("连接详情")
    expect(html).not.toContain("abcd:ef01:2345:6789")
    expect(html).not.toContain("1111:2222:3333:4444")
    expect(html).not.toContain("在线")
    expect(html).toContain("收到的邀请")
    expect(html).toContain("Design Review")
    expect(html).toContain("SLA助手")
    expect(html).toContain("已发出")
    expect(html).toContain("Infra Ops")
  })

  const noop = () => undefined
  const view = (contacts: ContactRowView[]): ContactsView => ({
    contacts, supported: true, reason: null, homeBotId: "voxloom", yourFingerprint: "1111:2222:3333:4444",
  })
  const actions = { onShare: noop, onAdd: noop, onSync: noop, onAccept: noop, onDecline: noop, onRemove: noop }

  test("incoming contact requests expose the fingerprint and undelivered state, without contact privileges", () => {
    const request = { ...contact("ct_bob", "Bob", "pending_in"), noticePending: true }
    const html = renderToStaticMarkup(<ContactsListView {...actions} view={view([request])} busy={false} feedback={null} />)
    expect(html).toContain(request.fingerprint)
    expect(html).toContain("接受申请")
    expect(html).toContain("拒绝")
    expect(html).toContain("自动重试")
    expect(html).not.toContain("我的授权")
    expect(html).not.toContain("与 Bob 私聊")
  })

  test("a friend request by username says who, from where, and offers accept, refuse and block", () => {
    const request: FriendRequestRow = { botId: "voxloom", requestId: "fr_00000001", direction: "in", name: "bobby", state: "pending", note: "Lunch group", createdAt: 1 }
    const friends = (item: FriendRequestRow): FriendsView => ({ places: [{ botId: "voxloom", name: "Studio", username: "ann", address: null, problem: null, blocked: [] }], reason: null, requests: [item] })
    const render = (item: FriendRequestRow) => renderToStaticMarkup(<ContactsListView {...actions} view={view([])} busy={false} feedback={null} friends={friends(item)} />)
    const html = render(request)
    for (const text of ["好友申请", "bobby", "Lunch group", "Studio", "接受", "拒绝并拉黑"]) expect(html).toContain(text)
    expect(render({ ...request, state: "connecting" })).toContain("现在重试")
    const sent = render({ ...request, direction: "out" })
    expect(sent).toContain("撤回申请")
    expect(sent).not.toContain("拉黑")
  })

  test("adding a friend starts with the username; without a server it says what to do, and a card still works", () => {
    const dialog = (friends: FriendsView) => renderToStaticMarkup(<AddFriendDialog friends={friends} onClose={noop} onCard={noop} onAsked={noop} onRequested={noop} onChanged={noop} />)
    const html = dialog({ places: [{ botId: "voxloom", name: "Studio", username: "ann", address: "ann@192.168.1.20", problem: null, blocked: ["mallory"] }], reason: null, requests: [] })
    for (const text of ["对方的用户名或好友地址", "<strong>ann@192.168.1.20</strong>", "已拉黑 1 人", "用名片添加"]) expect(html).toContain(text)
    const none = dialog({ places: [], reason: NO_FRIEND_PLACE, requests: [] })
    expect(none).toContain("对方的好友地址")
    expect(none).toContain("发送申请")
    expect(none).toContain("用名片添加")
  })

  test("group invitations only offer owned, enabled, local agents and preserve human-only joining", () => {
    const invite: ContactGroupInviteRowView = {
      inviteId: "cgi_0123456789abcdef", contactId: "ct_bob", contactName: "Bob", contactFingerprint: "abcd:ef01:2345:6789",
      direction: "in", kind: "group", groupId: "grp_1", groupName: "Design Review", note: null,
      state: "pending", createdAt: 10, updatedAt: 10, expiresAt: Date.now() + 86_400_000,
    }
    const agents: AgentView[] = [
      localAgent("sla", "SLA助手"), { ...localAgent("bad", "Other"), owned: false },
      { ...localAgent("off", "Offline"), enabled: false }, { ...localAgent("peer", "Peer"), kind: "a2a" },
    ]
    const render = (item: ContactGroupInviteRowView) => renderToStaticMarkup(
      <ContactsListView {...actions} view={view([])} busy={false} feedback={null} groupInvites={[item]} localAgents={agents}
        onAcceptGroupInvite={noop} onDeclineGroupInvite={noop} />,
    )
    const html = render(invite)
    expect(html).toContain("SLA助手")
    expect(html).toContain("仅以本人身份加入")
    expect(html).not.toMatch(/Other|Offline|Peer/)
    expect(render({ ...invite, kind: "dm" })).not.toContain("SLA助手")
    expect(render({ ...invite, state: "expired" })).not.toContain("Design Review")
  })

  test("pairing shows both fingerprints only where needed and requires explicit trust for private networks", () => {
    const preview = { handle: "do-not-render", name: "Bob", fingerprint: "abcd:ef01:2345:6789", privateAddress: true, existing: null, note: null }
    const render = (trustPrivate: boolean) => renderToStaticMarkup(
      <AddContactDialogView preview={preview} busy={false} feedback={null} trustPrivate={trustPrivate}
        onClose={noop} onPaste={noop} onTrustPrivate={noop} onConnect={noop} />,
    )
    expect(render(false)).toContain(preview.fingerprint)
    expect(render(false)).not.toContain(preview.handle)
    expect(render(false)).toMatch(/<button[^>]*>立即添加<\/button>/u)
    expect(render(false)).not.toMatch(/<button[^>]+disabled[^>]*>立即添加/u)
    const mine = renderToStaticMarkup(
      <ShareCardDialogView cards={[]} expiry={7} note="" busy={false} feedback={null} onExpiry={noop} onNote={noop}
        onCreate={noop} onCopy={noop} onRevoke={noop} onClose={noop}
        outcome={{ status: "ready", handle: "do-not-render", inviteId: "ci_hidden", expiresAt: Date.now(), yourFingerprint: "1111:2222:3333:4444" }} />,
    )
    expect(mine).toContain("1111:2222:3333:4444")
    expect(mine).toContain("复制我的名片")
    expect(mine).toContain("重置名片")
    expect(mine).not.toContain("do-not-render")
    expect(mine).not.toContain("ci_hidden")
  })

  test("a late A2A reply cannot resurrect a removed contact or replace a newer draft", () => {
    const memory = new ContactThreads()
    const empty = { draft: "", history: [], sending: false, error: null }
    const pending = { ...empty, draft: "hello", sending: true }
    memory.reconcile(view([contact("ct_bob", "Bob")]))
    expect(memory.write("ct_bob/agent", pending, undefined)).toBe(true)
    expect(memory.write("ct_bob/agent", empty, undefined)).toBe(false)
    memory.reconcile(view([contact("ct_bob", "Bob")]))
    expect(memory.snapshot().get("ct_bob/agent")).toBe(pending)
    memory.reconcile(view([contact("ct_bob", "Bob", "removed")]))
    expect(memory.write("ct_bob/agent", empty, pending)).toBe(false)
    expect(memory.write("ct_bob/agent", pending, undefined)).toBe(true)
    memory.reconcile({ ...view([contact("ct_bob", "Bob")]), yourFingerprint: "aaaa:bbbb:cccc:dddd" })
    expect(memory.snapshot().size).toBe(0)
  })

  test("InviteDialogView renders 1-click 邀请好友 section above fallback invitation code", () => {
    const html = renderToStaticMarkup(
      <InviteDialogView
        outcome={null}
        invitations={[]}
        contacts={[
          contact("ct_0000000000000000000001", "Bob", "active"),
          contact("ct_0000000000000000000002", "Charlie", "pending_out"),
        ]}
        invitedContacts={new Set()}
        expiry={7}
        note=""
        busy={false}
        feedback={null}
        onExpiry={() => undefined}
        onNote={() => undefined}
        onCreate={() => undefined}
        onCopy={() => undefined}
        onRevoke={() => undefined}
        onInviteContact={() => undefined}
        onClose={() => undefined}
      />,
    )
    expect(html).toContain("拉好友进群")
    expect(html).toContain("Bob")
    expect(html).not.toContain("Charlie")
    expect(html).toContain("团队名片（可多人重复加入）")
    expect(html).toContain("复制团队名片")
  })

  test("NetworkPage offers a separate relay configuration in settings", () => {
    const html = renderToStaticMarkup(
      <NetworkPage
        initialSection="settings" status={null}
        bots={[]}
        agents={[localAgent("sla", "SLA助手")]}
        readBots={async () => ({ ok: true, value: [] })}
      />,
    )
    expect(html).toContain("中转服务器")
    expect(html).toContain("固定中转地址（可选）")
    expect(html).toContain("局域网共享（旧版直连）")
  })
})
