# DingTalk group duties in an Agent conversation

An owned VoxLoom Agent can work in several external DingTalk groups through the engine’s authorized DWS accounts. The desktop Details tab shows these assignments below Routines. A group can have different instructions and response rules from every other group served by the same Agent.

## From conversation to group

Type `/值守 Holmes 问题支持群`, or ask `值守「Holmes 问题支持群」和「SLA 项目群」` in an idle Agent conversation. The desktop opens the selected Agent's group picker. Multiple names are separate searches. Ordinary questions continue to the model. The picker can also be opened directly from Details. Search returns short-lived candidate handles and a hint to distinguish groups with the same name. The owner chooses the actual group before any binding is made.

The picker shows the native DingTalk organizations recorded by DWS on the machine running the selected Agent. Organizations currently available for a scoped group search have selectable handles. The DingTalk service checks access when the search runs. A single signed-in person may belong to several organizations. Select an organization or type `/值守 [平头哥半导体] Holmes 问题支持群`. For example, `值守阿里巴巴的「同名群」和平头哥半导体的「同名群」` keeps the two searches separate. Only an exact, unique organization name can initiate a scoped lookup. Identity display names and account aliases are never presented as organizations. When some listed organizations cannot be used, their names appear separately with a public reason. A network failure, timeout or unexpected CLI response does not imply that a login has expired. A confirmed expiry directs the owner to sign in to that organization. An unavailable organization has no selectable handle. An unqualified request never assumes the only visible organization is the intended one while the catalog is incomplete. When a search returns incomplete data, the picker distinguishes it from a completed search with no matches. If an expected organization is missing, verify the DWS authorization in the same engine’s VoxLoom Console under **个人资源 → 工作帐号 → 钉钉 DWS**, then refresh the organization list in Flybots.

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

VoxLoom owns the listeners, group context, routing, authorization, revisions and delivery. Flybots does not poll group messages or store a second set of bindings in its settings. The management API is a typed SDK operation scoped to the signed-in owner and selected Agent. It reuses the native twin service. The chat renderer receives a bounded projection over Electron IPC. Quick Ask, QCA and imported A2A agents do not expose these controls. On older engines the owner can still inspect existing groups and search through an existing twin. The sidebar does not display legacy identity labels. Selecting an organization requires the engine's native organization directory capability.

The picker tracks the engine, owner and Agent identity. A DWS profile handle belongs to one verified identity and credential generation. A changed account catalog clears open editors, candidate handles and pending searches. A group write carries the revision the owner saw. On a conflict the editor needs a fresh review. A failed refresh after a write does not cause the write to be replayed.

Flybots regression coverage is in `tests/dingtalk-duty-request.test.ts`, `tests/dingtalk-duties-ipc.test.ts`, `tests/dingtalk-duties-panel.test.tsx` and the IPC handler suite. Upstream tests cover the owner API, SDK projection and SQLite-backed digital twin behavior.
