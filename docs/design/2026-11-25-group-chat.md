# Group chat: people and their Agents in one room, across machines

Status: proposed; phases G1, G2 and G3 (engine and Flybots UI) are implemented, nothing else here is. Date: 2026-11-25.
Scope: Flybots (this repository) and VoxLoom (`../voxloom`: Chat API, Agent API, memory, Dream, A2A ingress).

## What was asked

1. Create a group chat that includes Agents. The owner of every Agent in it is a member automatically.
2. A group created in one Flybots appears, at once, in every other Flybots that runs or owns one of its Agents.
3. Agent memory is hierarchical: what an Agent learns in a group stays with the group until a dreaming step promotes it
   to the Agent's global, long-term memory.
4. Files and images.

## Using a group across your machines

From **Local agents → Groups → New group**, choose **This computer** under **Lives on** for a conversation between Agents on two different SSH servers. Pick the two Agents by the machine labels next to their names. The desktop can host this room with just its human administrator. Keep Flybots and both server connections running for live replies. Mention an Agent to give it the turn. A reply that mentions the other Agent can start the next turn under the engine's chain limits. With two or more Agents, **Who answers a message with no @mention** also lets you select a facilitator.

For a room that lives on one SSH server, select that server's Agent and a managed Qoder Cloud Agent marked **This computer**. An existing room offers the same choices in **Members**. Flybots must be running with a fresh desktop collaboration registration. The desktop engine signs for the cloud member. The group home still sequences the conversation, and the cloud Agent replies using the owner's Qoder account. A group turn requires the applicable native Qoder egress approval. A private Agent-call connection registered on a server grants no group membership. That is not the A2A import of the next sentence: an A2A Agent you imported into any of your VoxLoom engines can be picked too (marked **A2A**, with the sentence that its provider sees the room's recent messages), on the machine that holds the import; the replicas Flybots makes of an SSH server's Agents are not offered, because the real Agent is picked under its own machine.

A missing group-link capability, unreachable group home, or expired Qoder registration has a reason in the picker or on submission. Reconnect both machines or update VoxLoom and reopen the picker. When an error says the room was created, open its existing entry in Groups. **Members** shows who joined and lets an administrator add missing members or save the intended routing. One remote member can answer every message.

The app uses the Agent SDK 1.4.26 in this checkout (1.4.25 added free conversation; 1.4.26 added imported A2A members). The engines must advertise `groups` and `groupLinks` for cross-machine rooms. A Qoder member also needs the desktop engine's managed outbound support. The authority for allowed member sources is `GroupsService.memberSources` in `src/main/groups.ts`. `GroupLinks.prepareMembers` verifies the owner proof and `src/renderer/state/group-members.ts` explains eligibility in New group and Members. Run `bun test tests/group-links.test.ts tests/groups-g2.test.tsx tests/groups-ui.test.tsx` for placement, admission and recovery. `bun test tests/integration-groups-links.test.ts` uses two local VoxLoom processes and a scripted model to exercise group-link transport and the SSH-home Agent → desktop Qoder target → Agent exchange. It requires the sibling VoxLoom checkout and loopback listeners. Real SSH hosts and a live Qoder Forward account are separate acceptance scenarios.

## What exists today (surveyed 2026-11-25, VoxLoom `093cb0e0`)

| Need | Already there | Missing |
|---|---|---|
| A room with humans and Agents | VoxLoom Chat API (`/api/chat/v1`): `ChatRoom.kind: "group"`, members `human \| agent`, up to 100 (`src/chat/model.ts`, `store.ts`) | Only inside one VoxLoom; only mounted by the multi-account Workbench, never by `voxloom up`; owners are not added with their Agents |
| Who answers | `@handle` mentions, Agent-to-Agent relay, chain caps 12 runs / 3 per Agent (`src/chat/mentions.ts`, `coordinator.ts`, `chain-limits.ts`) | Rules for Agents on other engines; a policy for unaddressed messages |
| Push | Chat API `GET /live` (account-wide SSE over `chat_events`) | The Agent API has per-run SSE only; Flybots uses none of the Chat API |
| Group memory | `installation` store per group binding, `group_memory.propose / recall` with human confirmation, a group Dream that must not extract facts about members (`src/dream/dream-service.ts`) | One group store per Agent per room on its own engine; **any promotion from a group store to the personal store** |
| Isolation | Group-sourced runs neither receive nor learn personal memory (`personal-tools/service.ts`, `isGroupSourced`) | Nothing: this rule is kept |
| Across engines | A2A calls (one key, one Agent, one call); Flybots' ssh card sync | Any replication of state; any identity of the caller beyond a token id |
| Files | Run files 512 KiB × 8; artifacts 8 MiB; A2A file parts 8 MiB | Room attachments; images to the model through the Agent API (vision input exists for channel intake only) |

So the room model, routing, relay limits, group memory and Dream are reused. Four things are new: a room that spans
engines, automatic owner membership with consent, promotion between memory layers, and attachments.

## Design in one page

- **A group is a replicated, totally ordered event log.** One member engine is the group's **home**: it assigns sequence
  numbers. Every member engine keeps a **full replica**, so each Flybots shows the group from its own engine, each Agent
  reads the transcript locally, and the group is readable when the home is away.
- **A member is `(engine, account, human | agent)`.** Adding an Agent adds its owner (same engine, the Agent's
  `ownerAccountId`) as a human member in the same event. Someone else's Agent joins only after that owner accepts.
- **An Agent always runs on its own engine**, with its owner's model, tools and files. The home only decides *that* an
  Agent has the turn; the Agent's engine does the run and posts the reply.
- **Flybots learns of groups from a new account event stream** on the Agent API of each engine it talks to. The same
  stream finally gives the app "the Agent list changed" and "the model list changed" (today it re-reads on a timer).
- **Memory has four layers**: transcript → per-Agent group notebook (plus the group's shared pinboard) → the Agent's
  long-term memory → the person's memory. Group runs write only to the notebook. **Dream is the only way up**, with
  provenance, gates and the owner's say.
- **Attachments are content-addressed blobs** referenced from log events, fetched lazily, handled only by Flybots' main
  process, shown to the page as pixels through a read-only protocol, and given to Agents as run files or vision input.

```
 Flybots A (creator)                 Flybots B (owns Agent b)
   │ Agent API + /events               │ Agent API + /events
   ▼                                   ▼
 engine A  ── home of group G ──────  engine B  (replica of G; runs Agent b)
   │  log seq 1..n, blobs      group link (TLS, pinned, token scoped to G)
   └── ssh ── engine A2 on devbox (same person; replica of G; runs Agent a2)
```

## 1. Membership

**Identity.** `MemberRef = { engineId, accountId, kind: "human" | "agent", agentId? }`. `engineId` is new: a stable id
with an Ed25519 key pair each engine creates once (`<data>/control/instance-key`), shown as a short fingerprint. Account
ids are per engine, so the same person on two engines is two accounts.

**One person, several engines.** A Flybots that holds the owner login of several engines (this computer and the servers
it added) knows they are one person. It records a **person link** `{ personId, accounts: [(engineId, accountId)…] }`,
signed by each of those engines, and submits it with membership. The room then lists that person once, and "my Agents"
means the Agents of any linked account. No link is ever inferred from names.

**Owner follows Agent.** `member.added(agent)` carries `ownerOf: (engineId, accountId)`; the reducer adds that human
with `via: [agentRef]`. A human present only `via` Agents leaves when the last of those Agents leaves; a human added in
their own right stays. The UI shows "added because they own Builder", never a silent addition.

**Consent.**

| Who is added | What happens |
|---|---|
| The creator's own Agents (any linked engine) | Joined at once |
| Another person's Agent | `member.invited`; that owner's Flybots shows one card (who invites, the group's name, members, memory and retention policy, "your Agent will run on your model when mentioned"); `Accept` → `member.joined`, `Decline` → `member.declined`. Invitations expire after 7 days |
| A human with no Agent | Same invitation, addressed to the account |
| A QCA Agent (a Qoder Cloud Agent the member connected) | **Owned by the member who connected it**: it is theirs to add, like a local Agent, and joins at once in their own groups (by invitation of its owner in someone else's). It runs in Qoder's cloud: when mentioned, the owner's engine calls it with `contextId = groupId` and the recent transcript as context. Its replies are paid from its owner's Qoder account |
| An A2A Agent the member imported (`kind: "a2a"`, enabled, with a card; SDK 1.4.26, capability `groupA2aMembers`) | **The importer may add it**, like a local Agent, with a disclosure: on each of its turns the room's recent transcript (including other people's messages) is sent to its provider, its answers are written by the provider, and the call spends the importer's own key and quota. It is marked **A2A** in the picker, in Members and on its messages. Only the importer adds it: someone else's imported Agent is still refused (`not_owner`). A standalone A2A bot that exists only in Flybots is not an engine Agent and must be imported into VoxLoom first |

Joining exposes an Agent to other people's text and spends its owner's tokens, so acceptance is never implied by an
existing A2A key or by the ssh collaboration grant.

**Sharing outside groups is owner-only; in a group the importer may add their import.** Publishing over A2A, exporting a
bundle and the ssh card sync are still done only by an Agent's owner: a local Agent's owner is its `ownerAccountId`, a QCA
Agent's owner is the member who connected it, and an imported A2A Agent is never owned by its importer, so nothing about it
is published, exported or passed on (Flybots hides *Share* and *Export* for `kind: "a2a"`, and the engine refuses the same).
Since 2026-12-01 a group is the one exception, by the product owner's decision: the importer may put their own import in a
group, because the room is told plainly what that does (the disclosure above, shown in New group before Create, in Members
and as an "A2A" chip on the member) and the call is made by the importer's own engine with the importer's own key. Nobody
else gains access to the key, the address or the card: the engine holds them and no view carries them. Not supported for
such a member: group memory (no notebook, no pins it proposes, no Dream), tools and approvals, files and images (named in
words only), and a presence of its own (it is available only while its owner is present; an unreachable provider shows when
it is mentioned).

**Roles.** `admin` (the creator; can add and remove members, change settings, move the home), `member`. Any member can
leave. An owner can always remove their own Agent. Removing a member revokes its link token; it keeps what it already
replicated, and the UI says that removal cannot recall history.

## 2. The log and how it travels

**Events** (each `{ groupId, seq, eventId (ULID, chosen by the author), author: MemberRef, at, type, body, sig }`):
`group.created`, `settings.changed`, `member.invited | joined | declined | left | removed`, `role.changed`,
`message.posted { text, mentions[], replyTo?, attachments[] }`, `message.edited`, `message.deleted` (tombstone),
`reaction.set`, `turn.granted { agent, upToSeq, chainId }`, `turn.ended { agent, outcome }`,
`pin.added | pin.removed` (shared group memory), `file.removed`, `home.moved`.
Not logged: typing, streaming deltas, read markers (delivered live, kept per member).

**Order.** Only the home assigns `seq`. A member engine sends a *proposal* (`eventId`, body, signature) and learns the
`seq` from the stream. `eventId` makes every submission idempotent; a proposal the home never saw sits in the member's
outbox and is sent again. One sequencer means no merge logic and no duplicate turns.

**Authorship.** The author's engine signs `(groupId, eventId, type, body-hash)` with its instance key. Replicas verify
it against the engine keys recorded at `member.joined`. The home can withhold or reorder, but it cannot put words in
another owner's mouth.

**Transport.** Three cases, one protocol (`/api/group-link/v1` on the engine's existing A2A TLS listener):

| Members | Path |
|---|---|
| Same engine | In process |
| This computer and its ssh servers (one person) | The loopback forwards Flybots already opens for ssh collaboration (`remoteA2aForwards`) |
| Different people | The home's A2A listener (LAN or published address), certificate pinned, as A2A sharing does today |

Calls: `POST /groups/:id/proposals`, `GET /groups/:id/events?after=<seq>` (SSE, resumable), `GET|PUT /groups/:id/blobs/:sha256`
(ranged, resumable), `POST /groups/:id/join`. Each `(group, member engine)` gets its own bearer token scoped
`group:<id>`, minted at acceptance, stored in the engine's `credentials.json` like `mcp:<id>` entries, rotated every 30
days, revoked on removal.

**Catch-up.** A replica stores `lastSeq`; on connect it reads `after=lastSeq`. A hole is a refusal, never a guess. A
new member receives the log from `joinSeq − history` where `history` is the group's setting (`from_join`, the default
for other people's Agents; or `all`).

**When the home is away.** Flybots stops the engines it started when it quits (`--exit-with-parent`), so a home on a
laptop is offline whenever that Flybots is closed. This is stated, not hidden:

- Every replica stays readable. A post made meanwhile is shown as *waiting for <home machine>* and sent on reconnect.
- The New Group dialog names the home ("This group lives on devbox; others can post while it is running") and offers
  the creator's engines as choices, preferring one that other members can reach.
- `home.moved`: an admin moves the home to another member engine (the old home, if reachable, signs the last `seq`).
- Phase 4 adds automatic takeover: a lease with a term number; the member with the longest verified log takes the next
  term after the lease expires; queued proposals are sequenced by the new home. Until then moving is manual.

## 3. Who speaks

Reused from the Chat coordinator, run by the home:

- A message goes to the Agents it mentions. Agents mentioned in an Agent's reply get the next turns (relay), within the
  existing caps (12 runs per chain, 3 per Agent). The cap is a group setting bounded by those maxima.
- **Unaddressed messages** follow the group's `routing`: `mention_only` (default with two or more Agents),
  `facilitator` (one named Agent answers and may pass the turn), `single` (a group with one Agent: it always answers) or
  `open`, below. A new group is never `open` unless the person asks.
- **Free conversation** (`routing: { policy: "open" }`, SDK 1.4.25, capability `groupOpenRouting`). Every Agent hears a
  message that mentions nobody and decides, in character, whether to say something; staying silent is normal
  (`turn.ended { silent }`, not drawn). Turns are granted one at a time (`turn.granted` reason `routing.open`); the next
  grant is written in the same batch as the end of the previous turn, so a live conversation always has an open grant. An
  Agent that cannot take the turn (offline, muted, out of daily budget, or the caps used up) is skipped without a line.
  Switching a group TO `open` starts the discussion at once from the newest message (every Agent but its author hears it,
  even if it answered before); switching away ends it, and a turn already running may still finish. A person's message that
  mentions nobody redirects it; one that addresses Agents (an @mention or `@all`) ends it: the addressed Agents answer and
  the room is quiet. Only an admin changes the routing.
- **Cost.** Each Agent run is a model run on its owner's account. In a bounded free conversation the caps above apply
  (silent turns count as runs). **No limits** (`unbounded: true`, only with `open`) lifts the chain caps for open turns and
  for relays inside the open chain (mentions and `@all` keep them): it ends only when the Agents have nothing more to say,
  a person posts, an owner's own control stops an Agent (mute, daily budget, `ask_me`, appearing offline), a person presses
  Stop or the home goes away. The default daily budget is 100 runs per Agent and group when other people are in it; the
  owner can change it.
- **`@all`** (`@all`, `@everyone`, `@所有人`, `@全体成员`, ASCII in any case) in a PERSON's message gives every member Agent
  a turn (reason `mention`, under the normal caps) in every policy. The expansion is not in the message's `mentions`; the
  grants show who was asked. A member whose handle is one of the words keeps it (the word then means only that member). An
  Agent's `@all` does nothing.
- **Stop** (`POST /groups/:id/stop`; any person who is a member). It logs `floor.stopped`; every chain begun before it grants
  nothing further, and open turns (running, or waiting for their owner) are cancelled (`turn.ended` `cancelled`, reason
  `stopped`). It does not change the routing: the next message starts a conversation again. On the home a quiet room writes
  nothing; through a copy it is always handed to the home (`pending`).
- **In the app.** The group view carries the switch above the composer as one thin row: "Free conversation" and, enabled
  only while it is checked, "No limits", a "Saving…" status and a "?" button. The help that says what it costs and what ends
  it is the boxes' tooltip and a popover opened by "?" (Escape or a second press closes it); it opens once by itself the
  first time the switch is turned on. A disabled switch gives its reason as the tooltip and one ellipsized line in the row;
  a failed save stays a visible alert. A group can also be started from an Agent's own conversation ("New group…" in its
  header, or "New group with this Agent…" in its rail menu): the New group dialog opens with that Agent picked. Checking saves `open`; unchecking saves
  `mention_only` (`single` for a group of exactly one Agent, the engine's own default). The same choice is in Members and
  in New group. While anything runs the group view shows who has the floor and a Stop button; running or quiet is the set
  of open grants folded from the event stream, never polled. The mention picker offers "all: every Agent in this group" when
  the engine has the capability; `@all` is plain text without it. The page sees only booleans: whether the group's engine
  (its home, and a copy it is read through) offers all this.
- `turn.granted` is an event, so every replica shows "Builder is thinking…" from the same fact, and an Agent's engine
  acts on a grant exactly once (`chainId`, `agent`, `upToSeq` is its idempotency key).

**The run.** The Agent's engine starts a run in conversation `group.<groupId>` for that Agent, source `group`, with:
the transcript window (recent messages verbatim up to a budget, older ones through the per-Agent rolling summary the
Runtime already keeps per conversation), the member list with roles, its own notebook and the group's pins, and the
attachments of the messages in the window. The reply streams to the home as live deltas and is committed as one
`message.posted`. If the model writes nothing, `turn.ended { outcome: "silent" }` is still recorded.

**The owner's controls for their own Agent, per group** (stored on the Agent's engine, not in the log): `reply:
automatic | ask_me` (a draft waits in the owner's dock, like the twin's approval mode), `muted`, a daily run budget,
and which tools the Agent may use here. Budgets exist because every reply is paid for by that Agent's owner.

**Approvals.** A tool approval of an Agent's run goes only to its owner, in their Flybots' dock. Everyone else sees
"waiting for <owner>". Standing approvals do not apply to group runs unless the grant names the group: other members'
text is untrusted input, and "always allow" given in a private thread must not be steerable by a stranger.

### Presence

Offline is a first-class state, shown, never guessed from silence. There are two rules, by the kind of member:

**A local Agent shares its owner's state.** An Agent that lives on one of its owner's engines (VoxLoom `kind: "local"`,
on this computer or on a server that owner's Flybots runs) has no presence of its own. The owner and all their local
Agents are one presence unit, driven by that owner's Flybots:

| State | Means | For the room |
|---|---|---|
| `online` | A Flybots of the owner is running and connected to its engines; the window was used in the last 5 minutes | The owner reads and answers; their Agents take turns |
| `away` | Flybots is running (tray, or idle window) | Their Agents still take turns; what needs the owner (an approval, a draft in `ask_me` mode, an invitation) waits, marked "waiting for <owner>, who is away" |
| `offline` | No Flybots of the owner is connected (heartbeat every 20 s on the group link; offline after 60 s without one) | Owner and Agents are offline together. A mention of one of their Agents gets `turn.ended { outcome: "unavailable", reason: "offline" }` at once, not a 30 s wait; their posts made meanwhile queue in their engine's outbox |

This matches how the app works: Flybots stops the engines it started when it quits, so an owner who is gone has no
running Agents. It also keeps the room honest: nothing answers in a person's name, on their model, while they are not
there. An owner with several engines is `online` when any of their Flybots is; an Agent whose particular engine is down
while its owner is online is shown as that owner's Agent with a reason ("devbox is not connected"), which is a fault to
fix, not a presence state. Reasons that are the owner's own choice are shown the same way: `muted`, `no model`,
`budget used up`. An owner may set **appear offline**: the room sees `offline`, mentions of their Agents are refused,
and they still read.

**An A2A Agent and a QCA Agent have their own presence.** They do not live on a member's engine: an A2A Agent runs on
its provider, a Qoder Cloud Agent in Qoder's cloud. Whether the person who imported or connected them is at their
Flybots says nothing about them, and the reverse.

| Kind | Ownership | How its state is known | States |
|---|---|---|---|
| QCA Agent | The member who connected it (the importer is the owner) | The managed Qoder connection's own status (the PAT is valid, the cloud Agent exists and is callable) | `online`, `offline` (with Qoder's reason), `unknown` |
| Imported A2A Agent | Its provider's owner, never the importer | Its agent card is probed (authenticated, every 60 s while its conversation is open, with backoff) and the outcome of the last call is kept | `online`, `offline` (unreachable, or the key was refused: the reason is shown), `unknown` |

In a group an imported A2A Agent is a member through its importer (section 1, 2026-12-01): it has no presence of its own, it takes turns only while its importer is present (the same `owner_offline` gate as a local Agent), and an unreachable provider shows as a refusal when it is mentioned (`a2a_unreachable` and the other `a2a_*` reasons say what the owner can do). The A2A row above is what the importer also sees in their own rail and private conversation with that Agent. A QCA Agent is
owned by a member but is not tied to that member's presence: its owner can be offline while it is online, in which case
it cannot be reached through the room all the same (it is called by its owner's engine, which is down), and the room
says exactly that: "online at Qoder; <owner>'s Flybots is offline".

**Mechanics.** Presence is live state, not log content: the home keeps `{ unit, state, reason?, since }` in memory, where
a unit is an owner (with their local Agents) or one QCA Agent; it sends changes on the event stream; a replica that
loses its own link to the home marks every unit `unknown`, because it cannot know. Because the home may itself be the
engine of an owner who goes offline, the room is then read-only for the others (section 2, "When the home is away");
that is the same fact seen from the log's side.

## 4. Memory

```
L0  Transcript            the log; shared by all members; replicated
L1  Group notebook        per (Agent, group); private to the Agent's owner; on the Agent's engine
L1s Group pinboard        facts the room agreed on; `pin.*` events; shared by all members
L2  Agent memory          per Agent, across all its conversations (VoxLoom `personal` store)
L3  Person memory         per account, across that person's Agents (VoxLoom `person` store)
```

**Reading in a group run.** L0 window, own L1, L1s. **Not** L2 or L3 by default: this is VoxLoom's existing rule for
group-sourced runs, and it is what keeps an owner's private facts out of a room with other people. An owner may mark
individual L2 entries `shareable: groups` or `shareable: group:<id>`; only those are read.

**Writing in a group run.** `memory_note` lands in L1 as an *observation* with provenance `{ groupId, seqs[], authors[] }`.
`group_memory.propose` creates a pin proposal that a human confirms in the room (the existing 「确认沉淀」 flow, as a
button). Nothing a group run does writes L2 or L3.

**Dream: the only way up.** Nightly per Agent (existing scheduler, 03:30 by default) and on `dream_now`, a new stage
runs once per group the Agent is in:

1. **Consolidate L1.** Merge near-duplicates (existing `memory-consolidation`), drop what the transcript later
   contradicted, keep provenance.
2. **Propose promotions L1 → L2.** A candidate must pass every gate:

   | Gate | Rule |
   |---|---|
   | Policy | The group's `memory` setting is `may_be_learnt` (not `stays_here`), and the owner's per-group setting is not `never` |
   | Generality | Useful outside this room: a skill, a working preference of the owner, a durable fact about the world or the project. Room logistics and one-off decisions stay in L1 |
   | Other people | Nothing about another human member's private circumstances (the existing Dream rule); what a colleague prefers at work may go to a separate "people I work with" partition of L2, never to instructions |
   | Source trust | A statement by the Agent's own owner can become a preference. A statement by anyone else is recorded as "X said…", is never turned into an instruction, and cannot be promoted on that statement alone |
   | Corroboration | Seen on two or more days or in two or more chains, or confirmed by the owner |
   | Confidentiality | No secret, credential, or content of an attachment marked private |

3. **Probation.** A promoted entry enters L2 as `tier: observation`, tagged `origin: group:<id>`. It becomes
   `confirmed` when the owner approves it, or (the rule already designed in Aerie's `auto-evolve`) after runs in two or
   more other conversations read it and finished normally. Entries never reach L3 from a group without the owner.
4. **The Dream report.** Each morning the Agent's own thread in Flybots shows one compact card: "From *Release crew* I
   would like to remember 3 things" with `Approve all`, `Review`, `Not from this group again`. The per-group owner
   setting is `ask` (default), `auto` (only the low-risk categories: skills and world facts), or `never`.

**The way down.** Leaving or deleting a group purges that group's L1 on the Agent's engine (or archives it for 30
days, the owner's choice). "Forget what you learnt in this group" also removes L2 entries whose `origin` is that
group. Provenance makes both exact.

**Why this shape.** A room with several owners is the place where a model is most exposed to text its owner never
saw. Keeping group learning in a sandboxed layer, and making promotion a batch step with gates and a report, gives the
owner one small decision a day instead of a memory that drifts with whoever talked most.

## 5. Files and images

**Model.** `Attachment = { sha256, name, mediaType (sniffed, not trusted from the name), size, kind: "image" | "file",
width?, height?, thumb? (≤ 48 KiB WebP, inline in the event) }`. A message has up to 10. Blobs live at
`<data>/groups/<groupId>/blobs/<sha256>` on each replica that fetched them.

**Limits (group settings, bounded).** 25 MiB per file, 1 GiB per group, retention `forever | 90d | 30d`. Above 8 MiB
the transfer is chunked and resumable; a blob is accepted only when its hash matches.

**Sending (Flybots).** The page never sees a path or bytes, as today:

- *Attach…* opens a native dialog in the main process. Drag and drop and paste hand the main process a handle (the
  preload resolves a dropped file with `webUtils.getPathForFile`; a pasted image is read from the clipboard by the main
  process at send time, like quick ask's clipboard text). The page gets `{ handle, name, size, kind }`.
- The main process hashes, makes the thumbnail, optionally strips image metadata (on by default), uploads to its own
  engine, and posts the message with the attachment references.

**Viewing.** Images are drawn from `flybots-blob://<handle>`, a read-only protocol the main process serves from the
engine's blob store, allowed only in `img-src`, only for `png | jpeg | webp | gif` (SVG is never rendered). This is a
new, narrow exception to "files never pass through the page" and must be added to `AGENTS.md` with the feature: the page
may *display* an attachment's pixels; it still never gets a path, and cannot read the bytes back. Every other file is a
chip with *Save as…* and *Open* (native dialog and the system's default app, started by the main process, with a
warning for executable types). Thumbnails come with the event; the full blob is fetched on first view.

**Agents.** For a turn, the attachments in the window are given to the run:

- Images go as vision input when the Agent's model supports images (`RuntimeImageAttachment`, up to 8 × 8 MiB;
  larger ones are downscaled by the engine). This needs the Agent-API-to-images path VoxLoom lacks today. A model
  without vision gets "image: name, 1280×720" and may say it cannot see it.
- Other files are placed in the run's inbound-files directory and listed; text is extracted for the common types.
- An Agent shares a file with `group_files.share { path | artifactId }`. Sharing something from its owner's machine
  into a room with other people is an exfiltration path, so it is confirm-tier: the owner approves in their dock
  (standing approval allowed per Agent *and* group, never account-wide).

**Removal.** `file.removed` is a tombstone; every replica deletes the blob when it sees it. Across owners this is best
effort, and the UI says so.

## 6. VoxLoom changes

- **Mount the Chat coordinator in `voxloom up`** and generalise rooms to remote members (`chat_members` gains
  `engine_id`, `via_json`; `chat_messages` gains `event_id`, `sig`, `attachments_json`; new `chat_group_links`,
  `chat_outbox`, `chat_blobs`).
- **Instance identity** (`engineId`, Ed25519) and **person links**.
- **Group link** endpoints on the A2A TLS listener; token scope `group:<id>`.
- **Agent API**, capability `groups` (and `events`, `images`):
  `GET /events` (account SSE: `group.*`, `agent.changed`, `models.changed`, `change.pending`),
  `GET|POST /groups`, `GET|PATCH /groups/:id`, `POST /groups/:id/members`, `POST /groups/:id/invitations/:id/decision`,
  `POST /groups/:id/messages`, `GET /groups/:id/events?after=`, `PUT|GET /groups/:id/blobs/:sha256`,
  `PUT /groups/:id/agents/:agentId/controls`, `POST /groups/:id/read`; run input gains `images`.
- **Memory**: an `installation`-kind store keyed `(agent, group)` for L1; pins as events; the Dream stage of section 4;
  `shareable` on personal entries; provenance on every entry; control tools `dream_report`, `dream_decide`,
  `forget_group`.
- **Run posture** `group`: no personal memory, write tools confirm-tier, standing approvals only when group-scoped,
  transcript text marked as untrusted member input in the prompt.

## 7. Flybots changes

- **Main**: `groups.ts` (one view of a group merged across the engines that hold it, de-duplicated by `groupId`),
  `group-events.ts` (one `/events` subscription per engine, with resume), `attachments.ts` (handles, hashing,
  thumbnails, upload and download, the `flybots-blob` protocol), person links in `servers.ts`.
- **IPC** (`src/shared/ipc.ts`, chat window only): `groups.list | create | get | update | leave`,
  `groups.members.add | remove`, `groups.invitation.decide`, `groups.post`, `groups.history`, `groups.read`,
  `groups.agent.controls`, `attach.choose | paste | drop | remove | list | private | clear | save | open | removeFile` (as built in G4), event channel `groups.event`.
  Every payload is validated; the page never receives a token, an origin, a path or blob bytes.
- **Renderer**: a *Groups* section in the rail with unread counts; *New group* (name, icon, pick Agents across all
  engines and bots, see the owners that come with them, choose the home, memory and retention policy); the group view
  (the existing `Chat` with authors: avatar, name, machine chip; `@` autocomplete that works with the built-in IME;
  attachments in the composer and in bubbles; "waiting for <home>" on queued posts); a members panel; per-group
  controls for my Agents; the approval dock limited to my Agents' asks; the Dream report card in each Agent's own
  thread; invitations as cards in the inbox.
- **Quick ask** stays one Agent's own conversation; it does not post to groups.

## 8. Failure modes

| Situation | Behaviour |
|---|---|
| Home offline | Read-only replica; posts queue with a visible state; manual `home.moved`; automatic takeover in phase 4 |
| An owner offline | The owner and their local Agents are offline together; a mention is refused at once with the reason (section 3, Presence) |
| A QCA Agent offline | Its own state; a mention is refused at once with Qoder's reason; nobody else is affected |
| Someone tries to add an Agent they imported over A2A | Allowed for the importer when the engine that holds it and the home both have `groupA2aMembers`; otherwise listed disabled with the machine to update, and refused by the engine (`a2a_unsupported`, or `not_owner` / `invalid_attestation` / `invalid_body` from an older engine). An import without a card is `a2a_card_missing`. Someone else's imported Agent stays `not_owner`. A replica of an SSH server's Agent is never offered ("pick it under that machine instead") |
| An imported A2A member's provider fails | `turn.ended` with `a2a_gone`, `a2a_unavailable`, `a2a_key_missing`, `a2a_auth_refused`, `a2a_unreachable`, `a2a_certificate`, `a2a_needs_input`, `a2a_rejected`, `a2a_cancelled_by_provider`, `a2a_failed` or `a2a_unknown_outcome`: one sentence each in the timeline, saying what its owner can do (shared/groups.ts `reasonText`); an unknown code shows the engine's own `detail` |
| Two Flybots of one person | Both subscribe to the same engines; read markers are per account, so they agree |
| Clock skew | Order is `seq`; `at` is display only |
| A member forges an author | Signature check fails; the event is dropped and the admin is told |
| Runaway Agent loop | Chain caps, per-Agent daily budget, admin `mute` |
| Prompt injection from another member | Group posture: no personal memory, confirm-tier writes, statements by others never become instructions (section 4) |
| Removed member | Token revoked; no new events; history already held cannot be recalled (said in the confirmation) |
| Blob missing on the home | The chip says "not available"; any replica that holds the hash can serve it |
| Engines of different versions | Capability check at join; an engine without `groups` cannot be added and the dialog says which one |

## 9. Phases

| Phase | Content | Proves |
|---|---|---|
| G1 | One engine: rooms mounted in `voxloom up`, Agent API `groups` and `/events`, Flybots rail, New group, group view, mention routing, owners auto-added (trivially: one person) | The UI and the turn model; `/events` also retires the Agent-list and model-list polling |
| G2 | One person, several machines: instance identity, person links, group link over the ssh forwards, replicas, outbox | "Appears on every Flybots at once" |
| G3 | Memory: L1 notebook, pins, the Dream stage with gates, the report card, forget-by-group | Requirement 3 |
| G4 | Attachments: blobs, thumbnails, `flybots-blob`, images to the model, Agent file sharing with approval | Requirement 4 |
| G5 | Other people: invitations and consent, signatures, group links over the A2A listener, QCA Agents as members, per-owner budgets | Multi-owner rooms |
| G6 | Home lease and automatic takeover; retention and tombstone sweeps | Rooms that outlive one laptop |

G1 status (2026-11-25): **engine done** (VoxLoom `d3c6a654`: `groups` capability, `/groups`, per-group `/events`, `group.changed` / `group.activity` on the account stream); **Flybots UI done** (first version: rail section, New group, group view, `@` mentions, members panel, unread and read marker; see "Implementation notes (group chat G1 UI)" in `2026-11-14-flybots-design.md`). Not done in G1: attachments, edit/delete of a message, invitations, presence. Done afterwards with SDK 1.4.18 (VoxLoom `a7e8ae99`): approvals and questions inside a group (the turn waits for its owner; "waiting turns in groups" in the design doc) and Qoder cloud Agents as members ("Qoder Cloud Agents in groups"). 

G2 status (2026-11-25): **engine done** (VoxLoom `243978a3`, SDK 1.4.19: instance identity, person links, group links, replicas, outbox, presence, hand-over and forced takeover) and **Flybots done** (person link kept in step over the local engine and every server engine, one merged list of the person's groups, reads and posts through the home or a copy, queued posts with Withdraw, Agents of other machines added through attest / add / put with the partial failures handled, home choice, move and forced takeover with a native confirmation, machine chips, presence dots, home banner; see "Implementation notes (group chat G2)" in `2026-11-14-flybots-design.md`). The link rides the existing ssh collaboration path: each engine advertises its SSH A2A origin as `meta.engine.link`, the forwards make it reachable from the other, and two servers do not reach each other. Not in G2: owner online/away presence (only engine state), leave or remove from a copy, automatic takeover, groups made before G2 taking Agents of other machines. Phases G4 to G6 are untouched.

G3 status (2026-11-25): **engine done** (VoxLoom `0ca05fb0`, SDK 1.4.20: L1 group notebook, pins, the Dream stage with its gates, the report, per-group settings, `shareable`, forget-by-group; `docs/group-memory-client-wiring.md` there) and **Flybots done** (the Pinned panel and pin proposals in the timeline and docked above the composer, the Dream report card in the Agent's own conversation, the Members -> Memory section with forget and its native confirmation, `shareable` from a confirmed candidate; see "Implementation notes (group chat G3: group memory)" in `2026-11-14-flybots-design.md`). The app has no list of an Agent's long-term memory, so none was added. Open: whether the nightly time and the per-night group cap (5) are right (to be measured with real use).

G4 status (2026-11-25): **engine done** (VoxLoom `226bc2d9`, SDK 1.4.21: blobs, limits, `file.removed`, `group_share` behind the owner's approval, run images; `docs/group-files-client-wiring.md` there) and **Flybots done** (attach, paste and drop in groups and for pictures in an Agent's own conversation; hashing, thumbnails, metadata removal and a resumable upload in the main process; `flybots-blob` and its one CSP word; picture grids, a lightbox, file chips with Save as and Open (native confirmation), Remove file, the private flag, Members, Files, the share approval in words; see "Implementation notes (group chat G4: files and images)" in `2026-11-14-flybots-design.md` and the amendment in `AGENTS.md`). Not in G4: files other than pictures in an Agent's own conversation, text extraction of other file types for the page, editing a message's attachments, a disk cache of pictures.

G5 status (2026-11-25): **engine done** (VoxLoom `e40e553d`, SDK 1.4.22, capability `groupInvitations`) and **Flybots mostly done** (presence heartbeat and "Appear offline in groups"; invitations made on the home with the code kept and copied by the main process; joining with a consent card; people grouped by person with roles, removal after a native confirmation, leaving, your own Agents; the owner's controls per Agent and held drafts with Approve / Reject; `link.closed` makes the copy read-only; pre-join history as one sentence; turn outcomes `owner_offline`, `muted`, `budget_used_up`, `draft_rejected` in words; other people's waits as "waiting for <owner>"; see "Implementation notes (group chat G5: other people)" in `2026-11-14-flybots-design.md`). Not yet in Flybots: the `pin_self_confirm` reason on the Confirm button, a badge on the group row for a held draft while the group is not open, and a "delete the local copy" action after the link closed (the engine offers none here: the copy stays readable).

A2A members status (2026-12-01): **engine done** in the VoxLoom working tree (SDK 1.4.26, capability `groupA2aMembers`, `docs/group-a2a-members-client-wiring.md` there; not committed when this was written) and **Flybots done** (the capability reaches the page as booleans, per machine and per group `a2aMembers`; `memberSources` admits an enabled, callable import of the person's own account with `expectedKind: "a2a"` and refuses replicas and old engines in words; the attestation path, `addMyGroupAgents` and joining an invitation carry the kind; New group, Members, the join card, the timeline author line and the turn reasons show it). Not verifiable here: a live provider turn against a real A2A Agent.

Each phase ships with tests at three levels, as the rest of the app does: reducers and projections (pure), the
main-process services against fakes, and two real `voxloom up` instances linked on loopback (the pattern of VoxLoom's
`agent-api-a2a-import` ssh test).

## 10. Open questions

1. **Always-on home.** Should a server added over ssh be allowed to keep running after Flybots quits when it is the
   home of a group with other people? That contradicts today's invariant ("always stopped with it") and needs a
   deliberate decision; the alternative is G6.
2. **A relay for members behind NAT** who share no reachable address. Out of scope here; G5 requires that the home is
   reachable by the others.
3. **End-to-end encryption.** Links are TLS with pinned certificates and events are signed, but the home sees content.
   With engine keys in place, per-group content keys are possible later.
4. **Editing history.** `message.edited` keeps the original in the log; whether replicas show history is a setting to
   decide.
5. **Dream cost.** One extra model pass per Agent per active group per night; a cap (active groups only, a token
   budget) should be set from measurements in G3.
