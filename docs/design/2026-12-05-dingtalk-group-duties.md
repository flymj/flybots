# DingTalk group duties in an Agent conversation

An owned VoxLoom Agent can work in several external DingTalk groups through the engine's managed DWS account. The desktop Details tab shows these assignments below Routines. A group can have different instructions and response rules from every other group served by the same Agent.

## From conversation to group

Type `/值守 Holmes 问题支持群`, or ask `值守「Holmes 问题支持群」和「SLA 项目群」` in an idle Agent conversation. The desktop opens the selected Agent's group picker. Multiple names are separate searches. Ordinary questions continue to the model. The picker can also be opened directly from Details. Search returns short-lived candidate handles and a hint to distinguish groups with the same name. The owner chooses the actual group before any binding is made.

Existing digital twins for this Agent are read from the same engine. With multiple twins, the owner chooses which one to use. If this is the first assignment, the owner can create a twin using the current Agent without entering Agent IDs, server addresses or a separate bot configuration. Connecting DWS still requires the owner's authorization. New bindings and twins start paused.

## What the controls change

| Control | Engine behavior |
| --- | --- |
| Group row | Opens the group's role, instructions and response settings. Instructions apply to this group only. |
| Group switch | Changes only the binding's enabled flag. Resuming keeps its role, instructions, reply mode and permissions. |
| Twin switch | Suspends or enables all individually enabled groups of that twin. Other twins are unaffected. |
| Observe only | No default receiver, no text triggers and no proactive monitor. The engine can retain group context without running the Agent for each message. |
| Mention or named trigger | Can route a real platform mention to this twin or match configured trigger names. Choosing the default mention receiver can replace a previous receiver on the same DWS account in this physical group. |
| Content monitoring | Uses this group's instructions to decide when to intervene. The action can notify the owner, respond in the group, or follow the instructions. |
| Reply policy | Automatic or owner approval. Pending replies are reviewed in VoxLoom Console. Messages use the authorized DingTalk sender identity. Group resource sharing and tool approvals continue to use VoxLoom's existing controls. |

A group being enabled is saved configuration. The twin's transport state is displayed separately. Delivery still needs the engine and an authorized DWS connection. Sharing the owner's execution environment is a separate choice with consequences for the files, tools and local credentials accessible on the engine machine.

## Implementation and verification

VoxLoom owns the listeners, group context, routing, authorization, revisions and delivery. Flybots does not poll group messages or store a second set of bindings in its settings. The management API is a typed SDK operation scoped to the signed-in owner and selected Agent. It reuses the native twin service. The chat renderer receives a bounded projection over Electron IPC. Quick Ask, QCA and imported A2A agents do not expose these controls. Older engines return an upgrade message.

The picker tracks the engine, owner and Agent identity. A group write carries the revision the owner saw. On a conflict the editor needs a fresh review. A failed refresh after a write does not cause the write to be replayed.

Flybots regression coverage is in `tests/dingtalk-duty-request.test.ts`, `tests/dingtalk-duties-ipc.test.ts`, `tests/dingtalk-duties-panel.test.tsx` and the IPC handler suite. Upstream tests cover the owner API, SDK projection and SQLite-backed digital twin behavior.
