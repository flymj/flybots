# Contacts: people, not just Agents, connected peer to peer

Status: 1-click Contact DM + C1–C4 implemented (VoxLoom `capabilities.contacts`, `contactChat`, `contactGrants`, `contactGroups`, `p2pRelay`, SDK 1.5.4; Flybots Network → Contacts + P2P Relay + InviteDialog). C5 (person key) remains proposed. Date: 2026-12-11.
Scope: Flybots (this repository) and VoxLoom (`../voxloom`: `src/contacts`, Agent API `/contacts`, contact link `/api/contact-link/v1`).

## What was asked

Today a Flybots A2A connection is an Agent: one Agent's address, a 14-day key and a certificate pin (`flybots.a2a.v1`), one direction,
reachable on the local network. The ask: export the *person*, set up a real, standing connection between two people, and make it
decentralized, peer to peer and able to carry groups.

## The plan in five steps

| Step | What ships | What it proves |
|---|---|---|
| **C1** | A contact card, two-way pairing over today's public A2A listener, accept / decline / remove, signed engine-to-engine calls | Person to person, no new transport |
| **DM** | 1-click direct chat with any active contact (idempotent 2-person group, works symmetrically even if one side is NAT-only) | Zero-copy chat from the contact list |
| **C2** | Per-contact grants: which of my Agents a contact sees and may call, daily UTC budgets, `allowGroupInvites`; A2A 1.0 carried inside the signed contact link | Replaces per-Agent 14-day keys between contacts |
| **C3** | Key-dialed P2P transport (`vxp2p://<engineId>`), direct pinned TLS first → E2E-encrypted relay fallback (`voxloom relay`, SIGMA-I X25519+Ed25519 + AES-256-GCM) | Works behind home routers and office firewalls; relay sees only ciphertext |
| **C4** | Group invitations from the contact list; key-dialed group home over C3 relay; automatic takeover on by default (300s lease) | Rooms that depend on no single reachable machine |
| C5 | A person key above the engine keys: laptop, servers and phone as devices of one person | One identity everywhere |

The group protocol already built (G1 to G6: a signed, replicated log; one home that orders it; automatic takeover) does not change. What
changes from C3 on is how engines reach each other.

## C1: what is built

**The card.** `POST /contacts/invites` on the person's own engine mints one copyable code, `vxc1_…`: the engine's public A2A origin and
certificate pin, its engine id and Ed25519 key, the account and its display name, an invitation id, a one-time secret and an optional note.
The engine keeps only the secret's digest. The card works once, until it expires (default 7 days, at most 30), or until it is taken back.

**Pairing.** The other person's client asks *their* engine to read the card (`POST /contacts/preview`: local, nothing is sent) and then to
connect (`POST /contacts/connect`). That engine stores a `pending_out` row and calls the inviter's engine (`POST /api/contact-link/v1/requests`,
pinned TLS), presenting the secret and signing the call with its own engine key. The inviter's engine stores a `pending_in` row with the
other person's name and engine fingerprint, and tells the inviter's client (`contact.changed`). The inviter accepts or declines; either side
removes later. Using the card of someone whose own request is already waiting accepts that request: both people asked.

**The contact link.** Three calls, every one signed by the calling engine over the audience engine, the invitation or contact addressed,
the method, the path, a time and a nonce (`Authorization: VoxContact v1.<engine>.<ms>.<nonce>.<sig>`). The scheme and the payload's first
line are not the group link's, so a signature made for one is never valid on the other. Calls outside a 5 minute window, or with a nonce
seen before, are refused. The peer engine's key is learned with the first request (which also proves the one-time secret) and pinned: a
card that names a known engine under another key is refused (`engine_key_mismatch`). A card locks after 10 wrong secrets.

| Call | Who calls | What it does |
|---|---|---|
| `POST /requests` | the invitee's engine | presents the card's secret for one of its accounts; creates `pending_in` there |
| `GET /contacts/:id` | the other engine of that relation | how this side stands: `pending`, `active`, `declined` or `removed` |
| `POST /contacts/:id/notice` | the other engine of that relation | this side became `active`, `declined` or `removed` |

**Who reaches whom.** Only the inviter's engine needs a public address (it is on the card). An invitee without one asks about its request
every 60 s until it is answered, and `POST /contacts/sync` asks at once, also about active contacts it cannot otherwise hear from. A change
one side cannot deliver at once is kept (`noticePending`) and retried. A card address on a private network needs the person's explicit yes
(`allowPrivate`), exactly as for group invitations.

**What Flybots shows.** Network → Contacts: requests to answer (name, the other computer's fingerprint to compare out of band, Accept,
Decline), contacts (Remove, behind a native confirmation), requests sent (Withdraw), and what ended. "Share my contact card…" makes a card
on this computer's VoxLoom and copies it from the main process; the page sees a handle, never the card. The panel shows this computer's own
fingerprint, so each person can read theirs to the other.
"Add a contact…" reads a card from the clipboard (in the main process, on that press) or from the field, shows who it is from and asks
before a private-network address is called. The list follows `contact.changed` hints.

**What a contact grants in C1.** Nothing but the relation: a name and an engine fingerprint on each side. It is the trust anchor C2 builds on.

## Invariants

- A contact card is a capability: it is minted, held and copied in the main process, never logged, never in settings, never shown.
- The page sees names, fingerprints, states, times, notes and opaque local ids (`ct_…`); never an engine id, key, origin or certificate pin.
- Every contact-link call is signed; no bearer token exists for it. A key, once seen for an engine, is pinned.
- Removal ends the relation on both sides; what either side already has (a name, a fingerprint) cannot be recalled.

## Verification (2026-12-10)

| Where | What | Result |
|---|---|---|
| VoxLoom `tests/contacts.test.ts` | card codec, two engines in one process, pairing, decline, removal both ways, revoked, expired and locked cards, key mismatch, own card, unreachable inviter, retried notice, both people asking, signed-call refusals, body limit | 14 pass |
| VoxLoom `tests/agent-api-contacts.test.ts` | the `/contacts` routes end to end, private address policy, closed error codes with reasons, contract routes and event | 4 pass |
| VoxLoom `tests/agent-client-contacts.test.ts` | the SDK against two engines' routes; SDK constants equal the contract | 2 pass |
| Flybots `tests/contacts.test.ts` | the main-process service (the card never in a result, clipboard copy, preview, private address, refusals in words, transient retry, native confirm) and every IPC validator and surface | 12 pass |

Not run here: VoxLoom `tests/agent-api-contract.test.ts` (the contract builder needs dependencies this environment could not install; the
committed JSON was updated with the builder's own rules), the typechecks of both repositories, the renderer test of `ContactsPanel`, and a
real two-machine pairing. Run them before merging.

## C2 onward, briefly

- **C2 grants.** Per contact: which Agents are visible and callable, a daily budget per Agent, whether the contact may invite me to a group.
  The Agent directory and A2A calls travel over the contact link, authenticated by the engine keys, so no per-Agent key is minted or
  re-shared. The `flybots.a2a.v1` connection stays for A2A peers that do not run Flybots.
- **C3 transport.** Dial by key: direct, then hole-punched QUIC, then an end-to-end encrypted relay that sees only ciphertext and metadata.
  A relay run by the organisation avoids depending on public relays (which may be unreachable from some networks). Spike first whether a
  native QUIC library loads inside the Bun-compiled VoxLoom; otherwise run it as a small sidecar.
- **C4 groups.** Invitations go to contacts; the home is dialed by key, so "the home must have a reachable address" stops being a constraint
  and the takeover eligibility rule holds for every member engine.
- **C5 person key.** A key per person, kept by Flybots in the OS keyring, that certifies the person's engines and phone; a contact then
  names a person, not an engine.
