# Vivarium marketplace in Flybots

Open an owned VoxLoom Agent or a Qoder Cloud Agents Bot in the desktop app, then open **Agent settings → Skills**.
Search reads Vivarium directly from the desktop and separately reads the selected target. Refresh checks both catalog
revisions. Downloads use the revision shown in the search results. A package update preserves the existing selection
of Agents, and enabling a package selects its skills for the current Agent.

Flybots defaults to the Vivarium Git source at `git@code.alibaba-inc.com:luoti.mj/vivarium.git`. Set
`FLYBOTS_VIVARIUM_SOURCE` before starting Flybots to use an HTTPS or SSH Git source, or an absolute path to a Git mirror
with `catalog.json` committed on its HEAD. The app keeps a local search cache. For SSH sources, configure access before
refreshing. The VoxLoom that Flybots starts on this machine receives the same source. Existing and SSH-managed VoxLoom engines use the default unless configured otherwise. To override it, set
`VOXLOOM_VIVARIUM_SOURCE` on that engine before starting it. Its source can be a separate mirror as long as it
exposes the same revision. The VoxLoom version must advertise the `marketplaceSkills` capability.

QCA bindings use explicit mappings because Qoder skill IDs and versions differ from Vivarium package and entry IDs.
Use Qoder Forward to import the skill for the appropriate account and Identity. [Qoder Forward Create a Skill](https://docs.qoder.com/cloud-agents/api/forward/skills/create)

Set `FLYBOTS_VIVARIUM_QCA_MAPPINGS` to a JSON array
before starting Flybots. The `qcaBotId` is the Bot key in the desktop application's `qca-shell.json` view cache. Match its
region, template, and Identity before configuring the mapping. Each mapping applies to the same configured Vivarium
source and one Vivarium package version.

```json
[
  {
    "qcaBotId": "qca-0123456789abcdef0123456789abcdef",
    "packageId": "compound-engineering",
    "entryId": "ce-plan",
    "version": "1.0.0",
    "skillId": "skill_example",
    "skillVersion": "3"
  }
]
```

Flybots checks that the exact native version is available to the selected Identity and reads back the Bot’s
binding after saving. A new Vivarium version requires its own mapping after import.
