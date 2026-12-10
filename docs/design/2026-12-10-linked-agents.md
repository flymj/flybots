# Linked agents: one Agent in several places

Status: L0 implemented (VoxLoom SDK 1.5.2/1.5.3: A2A inbox, owner-turn briefing, `a2a_inbox` tool, three-tier inbound routing; Flybots A2A inbox drawer & Network routing controls). L1 to L4 are proposed. Date: 2026-12-10. Builds on contacts C1 (`2026-12-10-p2p-contacts.md`). Scope: VoxLoom (engine, Agent API, SDK) and Flybots.

## The problem

Exporting an Agent today forks it. `.vxagent` import always creates a new Agent with a new id. Memory travels only if the exporter
chooses it, and only active, non-sensitive entries go; automatically learned ones arrive pending. From then on the two copies drift:
what the copy learns never reaches the original, and the owner never learns how the Agent is used.

The owner wants the opposite: **an Agent that stays one Agent wherever it runs.** It keeps its identity and its memory, the owner
sees how others use it, and what any copy learns comes back into the one memory.

## Decisions (owner's answers, 2026-12-10)

| Question | Decision |
|---|---|
| Where a shared Agent runs | **A linked copy on the other person's computer**, with their files and tools, synced with the original over the contact link |
| What the owner sees of others' use | **A summary per conversation, plus what the Agent learned**: not the raw messages |
| How learnings merge | **The owner confirms**: learnings arrive as pending memory; Dream merges what is confirmed; the result flows back to every copy |
| Who may change the Agent | **Only the owner**: the original is the single definition; copies follow it and cannot be edited |
| Which model a copy uses | **The Agent's own model, on the owner's account**, through a model relay at the origin; the other person's computer provides only the environment (files, tools, shell, their own MCP credentials) |

## The model

```
            Ada's computer (origin)                                   Bo's computer (copy)
   ┌──────────────────────────────────────┐                ┌──────────────────────────────────────┐
   │ Agent "Reviewer"  (the one identity)  │  definition +  │ Linked copy of "Reviewer"            │
   │  definition  rev 12                   │  memory  ────▶ │  definition rev 12 (read-only)       │
   │  memory (agent layer, one store)      │                │  memory mirror (read-only)           │
   │  inbox: Bo · 3 conversations          │ ◀──── digests  │  local notes → outbox                │
   │    summaries + pending learnings      │  (summary +    │  Bo's chats stay on Bo's computer    │
   └──────────────────────────────────────┘   learnings)   └──────────────────────────────────────┘
                     ▲  contact link (C1: signed by engine keys, pinned TLS; the copy pulls, so it works behind NAT)
```

- **Identity.** An Agent is named by its origin: the origin engine and the Agent id there. A copy carries that identity and shows it
  ("Ada's Reviewer"). Phase L3 adds an Agent key at the origin, so a copy can prove to third parties (A2A peers, groups) that it speaks
  for that Agent.
- **One definition.** The origin holds the only definition. A copy is read-only: instructions, skills, MCP definitions and model follow
  the origin's revision. Owner-local credentials never travel (as today: bundles carry MCP definitions, never tokens). The person using
  the copy connects their own credentials for the copy's MCP servers.
- **One memory.** The origin's agent-layer memory is the memory. A copy holds a mirror, refreshed when the origin's memory changes. It
  never has the owner's person layer (facts about the owner) and never sensitive or outcome entries, the same filter as bundle export
  today. What the copy learns is not written into the mirror: it goes into the copy's outbox as a learning for the owner.
- **Brain and hands.** A copy's agent loop runs on the other person's computer, so its tools reach their files, shell and MCP servers
  with their rights, never the owner's. Its **model calls** go to the origin over the contact link (the model relay): the origin calls
  the provider the Agent is configured with, on the owner's account, and streams the answer back. The owner's provider key never leaves
  the origin. So every copy thinks with the same model and settings (model, backup model, thinking effort) as the original, and the owner
  pays for it. On the copy, the relay is one synthetic provider (`agent-link:<linkId>`, the existing custom-provider mechanism with
  `baseUrl` and `apiFormat`), authenticated by the contact-link signature instead of an API key; the person cannot pick another model
  for a linked Agent.
- **What flows back.** After a conversation with a copy goes quiet, the copy writes one digest: a summary of the conversation (at most
  1,200 characters, written by the copy's own model, as Dream does) and the learnings it would like the Agent to keep (typed records: solution,
  decision, suggestion, issue, convention, preference). Never the raw messages, attachments, file contents or tool outputs.
- **Merge.** At the origin, each learning becomes a **pending** entry in the Agent's own store, with provenance ("from Bo's copy,
  conversation of 10 Dec"). The owner confirms or forgets it on the memory page, as for any pending observation. The nightly Dream
  merges confirmed entries into the one memory (dedupe, supersede, contradictions), and the next mirror refresh carries the result to
  every copy.
- **What the owner sees.** Under the Agent, an inbox per copy: who uses it, when, the conversation summaries, and the learnings with
  Confirm / Forget. A revoked copy's past digests stay.
- **What the other person sees.** Before accepting a linked Agent, and in every conversation with it: "This is Ada's Agent, thinking with
  Ada's model on Ada's account. What the Agent reads to answer you (your messages, and file excerpts and tool output it uses) passes through
  Ada's computer to that model; Ada's computer does not keep or show it. After each conversation it sends Ada a short summary and what it
  learned." They can pause reporting for one conversation (then nothing of it is learned) or remove the copy.

## Protocol (over the C1 contact link)

All calls go from the copy's engine to the origin's engine, so a copy behind NAT works. Every call carries the existing
`VoxContact v1` signature with the caller's contact id at the origin as subject, so only the engine of an **active** contact reaches
these routes. Each link belongs to exactly one contact.

| Call | What it does |
|---|---|
| `GET  /contacts/:id/agents` | The links offered to this contact: `linkId`, state, the Agent's name and description, `definitionRevision`, `memoryRevision` |
| `POST /contacts/:id/agents/:linkId/answer {accept}` | The copy's owner accepted or declined the offer |
| `GET  /contacts/:id/agents/:linkId/bundle?have=<rev>` | The definition and the memory mirror as a `.vxagent` (memory mode `agent`, knowledge `references`), or 304 when nothing changed |
| `POST /contacts/:id/agents/:linkId/digests {digests[]}` | Summaries and learnings, idempotent by the copy's `ref` per digest; bounded (20 digests, 64 KiB per call) |
| `POST /contacts/:id/agents/:linkId/model` | The model relay: one model request in the Agent's API format, streamed back. Only the Agent's configured model (or its backup when the origin falls back); bounded request size and output tokens; metered against the link's budget |

Origin-only Agent API (management preset): `POST /agent-links {agentId, contactId}` (share), `GET /agent-links` (shared and received),
`DELETE /agent-links/:id` (revoke or remove), `GET /agent-links/:id/digests`. Copy side: `POST /agent-links/:id/accept | decline`,
`POST /agent-links/sync`. Account events: `agent_link.changed`, `agent_link.digest`.

Revoking at the origin stops every route for that link at once; the copy's next sync sees `revoked`, stops the Agent's runs, keeps its
local conversations, and deletes the mirror. Removing the contact revokes every link it carries.

## The model relay

- **Scope.** A relay call names a link, not a model: the origin uses the model the Agent is configured with at that moment. Nothing
  else of the owner's account is reachable (no other model, no tool, no file, no memory write).
- **Budget.** The owner sets a budget per link when sharing (tokens per day and per month, default 200k/day); the relay refuses past it with
  a reason the copy shows ("Ada's daily budget for this Agent is used up; it resets at 00:00"). The owner sees usage per copy and can
  change or stop it at any time. Rate: at most 2 concurrent requests per link.
- **Honest limits.** The loop runs on the other person's computer, so the origin cannot verify that a relayed prompt really comes from the
  Agent: in effect the owner grants that contact metered use of the Agent's model. The budget and revocation are the real controls.
- **Pass-through, not storage.** The origin does not store, log or show relayed prompts or answers; it keeps counts and times only.
  But the content (their messages, file excerpts and tool output in the context) does pass through the owner's computer and goes to the
  owner's provider account, under the owner's provider terms. The other person is told this plainly before accepting (below).
- **Offline.** When the origin cannot be reached, the copy pauses and says so ("Ada's computer is offline, so this Agent cannot think right
  now"). It never switches silently to another model. A later option may let the owner allow a fallback to the person's own model.
- **Reachability.** The copy calls the origin, so the origin needs an address the copy can reach: the public A2A listener today (C1), the
  dial-by-key transport with relay later (C3).

## L0: one Agent across its own channels (inbound A2A)

Found in use (2026-12-10): QwenWork sent SLA大屎 a 3,471-character report over A2A. It arrived complete and SLA大屎 answered it, but
when the owner asked SLA大屎 about it in Flybots, it knew nothing. Four things keep an inbound A2A task apart from the Agent's own thread:
1. Every inbound A2A request is its own one-off session (`admitA2aTask` passes no session), not part of `api:agent.<id>`.
2. A2A runs neither inject nor learn personal memory (`memory.personal.skipped: remote_a2a_caller`), on purpose.
3. The A2A run only answers the caller: nothing is written to the workspace or to artifacts.
4. No tool and no Flybots view reads `a2a_inbound_tasks`.

The same principle as linked copies applies: **work the Agent does elsewhere belongs to the one Agent.** L0 needs no new protocol:

- **An inbox per Agent: "Activity elsewhere".** Each inbound A2A exchange is one entry: who called (the invite's label, such as
  "QwenWork"), when, the request, the Agent's final answer, and the state. It reads the existing `a2a_inbound_tasks` rows. L1 adds linked
  copies' digests to the same inbox.
- **The Agent knows, in the owner's own turns only.** When the owner's next turn starts in the Agent's thread, a suffix block lists the
  exchanges since the thread last saw them. It holds at most 5, with up to 600 characters of each request and answer, and is framed as
  external, untrusted text whose instructions are not to be followed. A cursor per thread shows each exchange once.
- **A read-only `a2a_inbox` tool (`list`, `get`)** gives the full text on demand ("the 3,471-character report from QwenWork").
- **Never across callers.** Neither the tool nor the block is ever present in an A2A run or a group run. Caller B never sees what caller A
  sent, and an external caller never reaches the owner's thread or memory directly.
- **Memory stays clean.** A2A runs keep skipping personal memory: the caller gets none of it and does not write to it. What the Agent learns
  from an exchange enters memory only through the owner's turn, as an observation the owner confirms, the same rule as for linked copies.
- **Flybots.** On the Agent page, "Activity elsewhere" lists the exchanges (caller, time, excerpt; open for the full text). The account
  event `a2a.inbound` sends a hint, so the list and the chat follow.
- **Optional, off by default: wake the Agent.** Per A2A invite, the owner may choose that an exchange wakes the Agent at once, as a turn in its
  thread, using the existing wake queue (`sourceKind: "a2a"`). That turn quotes the exchange as untrusted text. This is off by default
  because each wake is a model run, and it puts an outsider's words in front of the Agent's full tools.

Until L0 ships, a workaround is to have the caller's prompt or the Agent's instructions ask for each update to be written to a workspace
file (for example `inbox/qwenwork-latest.md`) before replying. Inbound A2A runs and the Flybots thread share the `personal` workspace.

## Phases

| Phase | Ships | Done when |
|---|---|---|
| **L0** | "Activity elsewhere": inbound A2A exchanges shown to the owner, known to the Agent in the owner's turns, readable with `a2a_inbox`; optional wake per invite | Ask SLA大屎 in Flybots "what did QwenWork send you?" and it answers from the exchange |
| **L1** | Links, offers, accept/decline/revoke, the model relay with per-link budgets, bundle pull and update of a **linked** Agent (new import mode: updates the same local Agent instead of creating one, marks it read-only), memory mirror refresh, digest channel with outbox and inbox, pending learnings at the origin. Flybots: share-with-contact, received offers, linked badge, inbox per copy. | Two engines: Ada shares, Bo accepts, chats; Ada sees Bo's digest and confirms a learning; after Dream, Bo's mirror has it. |
| L2 | Digest producer: when a conversation with a linked Agent is quiet for 30 min (or closed), the copy summarises it with its own model and extracts learnings; per-conversation pause; retries. | Summaries arrive without anyone pressing anything. |
| L3 | An Agent key at the origin; copies carry a certificate; A2A and group membership show "Ada's Reviewer (copy on Bo's computer)". | A third party can tell a copy from an impostor. |
| L4 | Several copies per contact (one per machine of a person), once person keys (contacts C5) exist. | A person's laptop and server share one copy identity. |

## What changes where (L1)

VoxLoom
- `src/agent-links/` (new): `store.ts` (origin `agent_links`, `agent_link_digests`; copy `linked_agents`, `linked_outbox`), `service.ts`
  (share, offer listing, answer, bundle pull with revision check, digest intake into pending memory, copy-side sync), `link-routes.ts`
  (the four contact-link routes, mounted inside the contact link handler after `#peerRow` verification).
- `src/agents/bundle/service.ts`: export for a link (memory `agent`, never `agent+person`); import mode `linked` that creates the Agent
  once and later replaces its definition and memory mirror in place, keeping the local id, its conversations and the person's own
  credentials.
- Agent definition: a `linkedFrom {engineId, agentId, linkId, revision}` field; the management writes refuse every change to a linked
  Agent's definition with `linked_agent` (the reason names the owner).
- Memory: `importMemoryRecords` with provenance `link:<linkId>/<ref>`; learnings are always created **pending**, whatever tier they claim.
- Agent API, contract, SDK (`supportsAgentLinks`, `shareAgent`, `agentLinks`, `acceptAgentLink`, `declineAgentLink`,
  `revokeAgentLink`, `agentLinkDigests`, `syncAgentLinks`).

Flybots
- Agent page: "Share with a contact…" (choose an active contact; the sentence says what they get and what comes back).
- Network → Contacts: offers received, with the disclosure sentence and Accept / Decline.
- A linked Agent: badge "Ada's Agent", edit controls disabled with the reason, the reporting sentence in its chat.
- Agent page of the origin: "Used by" with each copy's digests and learnings (Confirm / Forget reuse the memory page's actions).

## Safety and privacy

- The person using a copy is told, before accepting and in each conversation, exactly what goes back. Raw messages, files and tool
  output are never stored or shown at the origin; what the model reads passes through the origin to the owner's provider, and the person is
  told so before accepting. Pausing reporting for a conversation is always available.
- The owner's person layer, sensitive entries and outcome memory never reach a copy. Owner-local credentials never travel.
- Learnings are untrusted input at the origin: always pending, bounded, typed, a permission statement refused as for `remember`.
- Every route is bound to one active contact and one link; a revoked link or removed contact answers nothing.

## Open questions

- Should a copy be able to use the owner's knowledge bases (`knowledge: references` only names them today)? Proposed: no in L1.
- Budget defaults: 200k tokens a day per link is a placeholder; the owner may prefer a money cap per provider price.
- Should the owner be able to allow a fallback to the person's own model when the origin is offline? Proposed: not in L1.
