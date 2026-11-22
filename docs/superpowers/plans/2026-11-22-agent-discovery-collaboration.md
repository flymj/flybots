# Agent Discovery and Collaboration Implementation Plan

> For agentic workers, use superpowers:executing-plans for staged execution.

**Goal** — Connect Qoder and VoxLoom through the normal Flybots chat flow.

**Architecture** — Preserve public A2A profiles end to end. Bind Qoder sessions to VoxLoom tasks and reuse VoxLoom authorization and collaboration storage for peer calls.

**Tech stack** — Bun, TypeScript, Electron, VoxLoom Agent API and Qoder Forward.

- [x] Extend creation and public profile projection. Test purpose extraction and bounded skill metadata. Update the setup confirmation, Agent SDK projection and Flybots details. The authenticated collaboration directory is part of the bridge contract below.
- [x] Implement the VoxLoom bridge contract. Test duplicate event admission, caller and instance isolation, cancellation and revocation against real task records.
- [x] Wire the main process bridge to Forward sessions for scoped desktop text chats. Test peer discovery and tool results in both directions, preserving the source conversation and output policy.
- [x] Run repository tests, type checks and builds. Install the build and verify discovery, follow-up and one final answer from the daily chat UI using synthetic inputs.

## Session recovery and task admission

- [x] Provide SDK operations to reopen a specific Forward session using its recorded ID, identity, template, and last handled event. Cancel by that same session ID. Verify recovery using synthetic round trips.
- [x] Reject a VoxLoom delegation retry whose message differs from the original recorded request.
- [x] Admit the direct cloud run as an explicit parent in VoxLoom. Direct A2A requests already have durable request IDs but use a runner separate from local tracked tasks. Bind cloud callbacks to the durable request and the live turn, with an explicit scope, a deadline, and cancellation.
- [x] Extend child admission and revocation to recognize that direct parent. Check scope again for discovery, child start, child follow-ups, and delivery. Preserve the scope for descendants. Exercise cancellation and normal completion through the direct runner.
- [ ] Store the Forward session binding and checkpoint with the direct run. Resume after the last durably handled event. Use the Forward result idempotency key when reconciling a previously sent result.

## Local desktop acceptance

- QCA 合成联调 discovered flyclaw and used two real local calls to obtain 49 and 52. The QCA chat rendered one final reply containing FBC-IN-52.
- flyclaw discovered QCA 合成联调 and answered its clarification in the same delegated call. Qoder returned CODE-BLUE, and the flyclaw chat rendered one final reply containing FBC-OUT-BLUE.
- Verified the installed macOS bundle against the signed package. Both directions used only synthetic messages reviewed in the native dialog.
- This desktop mode uses text, a fresh explicit local scope for each Qoder turn, and per-message confirmation for unknown outbound data. The reverse direction currently uses the management-enabled private desktop entry. Restart closes an interrupted parent; completed Qoder turns resume from their saved session cursor.
