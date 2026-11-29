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

## Qoder Cloud Agents

**Import to Qoder and enable** appears when the selected Bot is active and its Qoder credential can list skills for the Bot’s
Identity. The upload uses the same credential and exact Identity. Qoder enforces upload permission on the request.
Set `FLYBOTS_VIVARIUM_QCA_IMPORT=0` before starting Flybots to hide and disable imports for managed deployments.
Flybots imports the initial release as a custom Skill in that Identity’s library and selects the exact native
version for this Bot. Other Bots keep their existing bindings.

The initial import accepts self-contained standalone Skills with a single matching `SKILL.md` and regular
non-executable files, up to 128 files and 10 MiB. Flybots preserves the file bytes from the displayed catalog
revision. If import succeeds and binding fails, Flybots remembers the native version so **Enable for this Agent**
can retry the binding. Multi-skill packages, unsupported file layouts and replacement releases can use a mapping
to a version imported by the Qoder administrator.

Explicit mappings associate Qoder skill IDs and versions with Vivarium package and entry IDs.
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
