import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ContactsListView } from "../src/renderer/components/ContactsPanel.tsx"
import { InviteDialogView } from "../src/renderer/components/InviteDialog.tsx"
import { NetworkPage } from "../src/renderer/components/NetworkPage.tsx"
import type { ContactGroupInviteRowView, ContactRowView, ContactsView } from "../src/shared/contacts.ts"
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
  test("ContactsListView renders 1-click Chat, C2 Agents & permissions toggle, C3 relay badge, and C4 group invites", () => {
    const view: ContactsView = {
      supported: true,
      reason: null,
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
        onToggleContact={() => undefined}
        onAcceptGroupInvite={() => undefined}
        onDeclineGroupInvite={() => undefined}
      />,
    )
    expect(html).toContain("P2P Relay connected")
    expect(html).toContain("Chat with Bob")
    expect(html).toContain("Agents &amp; permissions")
    expect(html).toContain("Group invitations from contacts")
    expect(html).toContain("Design Review")
    expect(html).toContain("SLA助手")
    expect(html).toContain("Group invitations you sent")
    expect(html).toContain("Infra Ops")
  })

  test("InviteDialogView renders 1-click Invite a contact section above fallback invitation code", () => {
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
    expect(html).toContain("Invite a contact")
    expect(html).toContain("Bob")
    expect(html).not.toContain("Charlie")
    expect(html).toContain("Or share an invitation code")
  })

  test("NetworkPage renders C3 P2P Relay configuration card in global strip", () => {
    const html = renderToStaticMarkup(
      <NetworkPage
        status={null}
        bots={[]}
        agents={[localAgent("sla", "SLA助手")]}
        readBots={async () => ({ ok: true, value: [] })}
      />,
    )
    expect(html).toContain("P2P 中继（NAT 穿透）")
    expect(html).toContain("Enable P2P relay")
    expect(html).toContain("Save relay")
  })
})
