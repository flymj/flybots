# Flybots

Flybots brings personal agents to desktop and iPhone. The desktop app opens on the **QCA workspace** with recent
conversations and pending decisions. **Local agents** opens the complete local [VoxLoom](../voxloom) app. The Electron shell starts its own VoxLoom as a
sidecar and speaks to it only through the published Agent API, via the vendored `@voxloom/agent-client`; the QCA workspace
talks to Qoder Forward through the main process. The design is in `docs/design/2026-11-14-flybots-design.md` and
`docs/superpowers/specs/2026-11-23-flybots-cross-platform-qca-design.md`; the binding rules are in `AGENTS.md`.

The main window has two pages, switched only through a typed IPC call (`app.page`), never a URL the page chooses: the QCA
workspace (`qca.html`, the default) and the local VoxLoom app (`index.html`). The workspace's **Local agents**
entry opens the local app; the local app's **← QCA workspace** button returns. Quick ask, *Open in Flybots* and the tray
still land a VoxLoom conversation on the local page. Each page is its own IPC surface: the QCA page gets the QCA shell and
the page switch, never the management channels (`CHANNEL_SURFACES` in `src/shared/ipc.ts`).

Status: slices F1 (chat window), F2 (quick-ask window with a global shortcut, tray, A2A bots with encrypted keys, Bots and
Settings views) and F3 (Linux package with a bundled VoxLoom, launch at login, Agent import/export). The macOS arm64 ZIP has passed integrity checks. Launch on a clean Mac remains unverified. Linux x64 users can update on demand from the family's shared directory. There is no
Windows build or Developer ID signing and notarization. See [the release guide](docs/release.md).

## Prerequisites

- `voxloom`: the one bundled in the package if there is one, else on your `PATH` (or `voxloomBin` in `settings.json`, or
  `FLYBOTS_VOXLOOM_BIN`; those two win over the bundled one). Flybots starts
  `voxloom up --exit-with-parent --json` for you and stops it when it quits; a VoxLoom you started yourself is used as it
  is and is never stopped.
- A VoxLoom login on this machine (`voxloom up` creates the owner and a local key; `voxloom login` if the app says so)
  and a model provider. On a fresh install the chat opens on a welcome that offers *Add a model provider…* (the key is typed in a
  separate secure window and goes to VoxLoom only); the status line offers the same, with the `provisions add-provider` command as
  the terminal way.
- Bun 1.4.2 (`.bun-version`) for install, test and build; Node 22.6+ only for `bun run e2e`.

The app's own files live in its user-data directory (`${XDG_CONFIG_HOME:-$HOME/.config}/flybots` by default on Linux;
`FLYBOTS_USER_DATA` sets it explicitly). An existing `Flybots` profile is also recognized. If both directories contain a
profile, Flybots keeps the active directory for that build and prints both paths at startup.
The user-data directory contains
`settings.json` (the Settings view writes it; you may also edit it) and `bot-keys.json` (encrypted bot keys, see Security).
`settings.json` holds `voxloomBin`, `dataDir`, `bots` (`{id, name, agentUrl}`), `quickAskShortcut` and the quick-ask memory.
On Linux, saving settings or encrypted keys flushes the new file, renames it, then flushes its parent directory.
If Flybots cannot read an existing settings document, startup stops before launching VoxLoom. Restore a readable
JSON object from backup in that profile and restart.
`FLYBOTS_VOXLOOM_DATA_DIR` / `FLYBOTS_VOXLOOM_BIN` are used when the setting is absent. The VoxLoom binary is looked up as:
setting, `FLYBOTS_VOXLOOM_BIN`, the bundled one (checksum verified), `voxloom` on `PATH`.

The packaged app always runs the VoxLoom it was shipped with, whether or not another VoxLoom (a service, one in a
terminal) already runs on the system: it keeps its bots and models in its own directory (`voxloom/` under the user-data
directory, unless a data directory is set) and leaves VoxLoom's default `~/.voxloom` alone. A package from before this
kept them in `~/.voxloom`; to keep using those, set *数据目录* under *设置 → 引擎与备份 → 自定义路径* to `~/.voxloom` (nothing else may be
running VoxLoom there). Only without a bundled VoxLoom (running from source, or with `voxloomBin` set) does the app
attach to a VoxLoom that already runs on the data directory.

After the bundled engine starts successfully, Flybots remembers its data directory in `last-engine-directory.json`
in the desktop profile. If a later launch finds that registry missing, or finds Agent files left behind by a missing
account registry, it stops and reports how to recover. Check the mount and selected directory before retrying.

### Upgrades and going back

On an Apple silicon Mac, `bash scripts/build-app.sh --install` in this checkout builds the newest main line, waits until Flybots is quit, puts the
new app in its place in Applications and opens it. The replaced app is kept as a zip in `~/Flybots-previous`, and
`bash scripts/build-app.sh --back` puts it back without a build. From nothing, in an empty folder:

```bash
git clone https://github.com/flymj/flybots.git && bash flybots/scripts/build-app.sh --install
```

It needs git signed in to GitHub, Node 22.6+ with npm and `xcode-select --install`. Without `--install` it only builds, on Linux x64 too.

A newer Flybots opens the data of an older one as it is; there is nothing to export. Quit the old one, replace the app and start it. Before the
new engine opens the data for the first time it copies Agents, conversations, memory, schedules, groups, contacts and keys, and Flybots copies its own
settings and encrypted keys to `upgrade-backups/` in the profile. *设置 → 引擎与备份 → 升级备份* lists the engine's copies and puts one back; what
that replaces is kept as another copy. To go back to an older Flybots, quit this one and start the old one: it reads the data as this version leaves
it, except what is packed or stored in pieces (below). Restore a backup first only when the data itself must be as it was before. Backups hold
keys and deleted conversations too; *删除* removes one.
Files that Agents made are not part of a backup and are not changed.

The files of Runs that finished more than 7 days ago are packed, and since 0.2.1 the engine also stores its Run records in pieces. An engine of
before cannot read those, so an old conversation may not go on there. `--back` (of `build-app.sh` and of `linux-server.sh`) does not convert them. Before
going back, let running tasks finish (one that began in the newer version cannot go on in the older one), quit Flybots, start it once as below, and
leave it open. After a minute it makes whole files again, about ten Runs a second.

- Mac: `open -a Flybots --env AERIE_ARCHIVE_DAYS=restore`. Linux: `AERIE_ARCHIVE_DAYS=restore flybots`.
- A server with systemd: `systemctl --user set-environment AERIE_ARCHIVE_DAYS=restore && systemctl --user restart flybots-server`; after `--back`,
  `systemctl --user unset-environment AERIE_ARCHIVE_DAYS && systemctl --user restart flybots-server`.

There is one Flybots. Older versions get no more updates, and the separate *Flybots Preview* of December 2026 is not built any more. An upgrade does not
touch Preview's data (`Flybots Preview` beside the `Flybots` profile). To bring the Agents made there into Flybots, with their skills, memory and
conversations:

1. In Flybots, open **设置 → 我的电脑**, enter `http://127.0.0.1:47825` under *地址、密码和停止开放*, press *开放登录…*,
   confirm, and set a password. The page shows your username.
2. Quit Flybots Preview, then open its data with the new Flybots. On a Mac, in Terminal:
   `open -n -a Flybots --env FLYBOTS_USER_DATA="$HOME/Library/Application Support/Flybots Preview"`; on Linux:
   `FLYBOTS_USER_DATA="$HOME/.config/Flybots Preview" flybots`.
3. In the window that opens, sign in to `http://127.0.0.1:47825` with that username under *其他登录方式* on the same page,
   and press *一键并入账号*. Then quit that second Flybots.

Schedules, groups, model keys and files stay in Preview's folder. Once nothing there is needed, the app and that folder can be deleted.

## What it does

- **QCA workspace (default).** Open an older conversation directly from *Recent*, or use *Waiting* for decisions across
  all listed conversations. Search matches words in bot names, titles and previews. The desktop home puts waiting
  conversations first. Open a conversation to read replies, inspect steps and handle supported approvals. The header
  lets you expand the conversation or return home. *Local agents* at bottom left opens VoxLoom.
- **Quick switch.** Press ⌘K on Mac or Ctrl+K on Windows and Linux. In QCA this focuses search. In the local app it
  finds Agents, groups, recent conversations and pages across machines. Try `draft` or `unread`, then use ↑, ↓ and Return.
  Text drafts live in this window. They are cleared on a page switch or window close.
- **Realtime voice.** Add a realtime voice model in *设置 → 模型 → 实时语音* (Alibaba Cloud Qwen-Omni-Realtime, OpenAI Realtime, or a
  server with the OpenAI API), and a phone button appears beside the message box. Speak with the Agent of that conversation; what you ask it to do runs as an ordinary
  message there. The provider and its key belong to this computer. See [realtime voice](docs/voice.md).
- **Agent settings.** Open *Agent settings* in a QCA Bot’s details or in the conversation header of an owned VoxLoom Agent.
  Both show model and thinking effort, skills, MCP servers, WebFetch, and connections. The controls follow the selected
  backend’s capabilities. QCA Bot defaults apply to new conversations for its runtime identity. *New conversation*
  can select a different model for that session. A reported session override appears in the conversation. The QCA account
  panel lists connections for a workspace identity. In *Agent settings → Connections*, check which Vault is bound to the Bot before
  starting a conversation that needs its credentials. A configured credential still needs a successful access check
  against the intended resource. See [the settings design](docs/design/2026-11-29-agent-settings.md).
- **Vivarium marketplace.** In desktop *Agent settings → Skills*, search by skill name, package, or task. Results show the
  marketplace version, the selected target’s installed version, and whether the skill is enabled for the Agent. Use
  *Refresh marketplace* to look for new versions. VoxLoom installs a package on the selected engine and binds its skills to
  the selected Agent. Updating keeps existing Agent bindings. QCA supports eligible standalone imports and can enable a mapped native version for the selected Bot. See [marketplace configuration](docs/vivarium-marketplace.md).
- **Agents as files.** An Agent you own can be exported as one `.vxagent` file and imported on another machine (see
  *Move an Agent between machines*). VoxLoom bots only.
- **Launch at login**, off by default, a switch in Settings (see *Launch at login*). **About** (tray menu) shows the app,
  Electron, SDK, Agent API contract and bundled VoxLoom versions.

- **Chat window (local app).** Reached via *Local agents*; **← QCA workspace** returns. Bots on the left (the local VoxLoom
  and any A2A bots you added), their Agents, conversations; streamed answers, questions, approvals (VoxLoom only), cancel.
  The left sidebar has one entry per place (会话, 联系人, 待确认, then Agents and 群聊); *设置* at its foot opens a menu on the left with the chosen page on the right. A failed queued message can be retried or removed in its original conversation.
- **Friends (desktop).** *Local agents → 联系人 → 好友 → 加好友*, with the other person's username. Usernames are those of one account server: the one you
  joined a team on, or your own computer once it takes sign-ins (*One set of Agents on several computers*). The member list of a team has *加好友* too. After
  they accept, you can chat (*私聊*) and each of you can pick the other under *好友* in *新建群聊*; they are in at once, see what is written from then on, and
  bring their own Agents with *把我的 Agent 加进来*. In a group everybody's Agents carry their owner's name, and `@all` asks all of them.
  *我的授权* has the switch for being asked first. Both computers need Flybots open to connect; messages between them are encrypted end to end and pass
  through that server. Two accounts that keep their Agents
  on one shared server are friends inside it; nothing leaves that server.
- **A friend who signs in nowhere (desktop).** Whoever has an account on a server gives the other person their address, shown under *加好友* with *复制*: `ann@192.168.1.20`.
  The other person enters it under *加好友*; you accept or decline as usual, and they need no account. It works in this direction only, because nothing can reach a computer
  that never contacted the server. The server's VoxLoom and both Flybots must be new enough. A friendship that one side ends disappears from both lists.
- **Friends by asking an Agent (desktop).** Say it in any conversation: *加 ann 为好友*, *加 ann@192.168.1.20*, *谁想加我？都接受*. The Agent does the rest and you confirm once, on the
  card above the message box. It works for the Agents of this computer and for those of the server you are signed in to; the friend always lands in the same list. An Agent on
  another server of yours cannot do it. Flybots has to be open, and both it and the VoxLoom of that Agent new enough.
- **Contact cards (desktop).** For two people who both have no such server: *加好友 → 用名片添加*. Use *我的名片 → 生成名片 → 复制名片* to send one person a one-time card privately.
  The recipient uses *加好友 → 用名片添加 → 从剪贴板读取*, compares fingerprints out of band, then chooses *发送申请*. Accepting a request grants no Agent access.
  Select a person to start *私聊*, use *我的授权* to grant individual Agents with optional daily limits, or message a shared Agent under *对方的 Agent*.
  Drafts and replies in this panel follow the contact and Agent across local views for this window only. See [the contacts design](docs/design/2026-12-10-p2p-contacts.md).
- **Teams (desktop).** *Local agents → 联系人 → Team*. Make a team, press *复制邀请* and send the text. The other person copies it, presses
  *加入 team*, picks a username and a password, and is in. Every member can press *开放我的 bot*; the others then chat with that bot, up to a number of
  requests a day. An opened bot only chats: it never reads its owner's files or runs commands. Somebody who joined with an invitation opens bots of their own
  computer; those answer while Flybots is open there, and the messages pass through the team's server. The person who makes the team needs an address the
  others can open (see *One set of Agents on several computers*). *重置* ends an invitation that went to the wrong people.
  *成员 → 用这个 team 建群* starts a group with those of the team who are your friends. Somebody without an account joins a team on a shared server the same way.
- **Connections (desktop).** *Local agents → 连接 → 我的分享* lists your local Agents and lets you label or revoke invitations.
  *已添加* opens saved peers and imports new ones. *电脑* is where you sign in, and lists your computers. *网络设置* controls LAN sharing, relay and proxy settings.
  Search for *联系人* or *连接与分享* with ⌘K. See [A2A address changes and cross-network pairing](docs/design/2026-12-12-a2a-roaming.md).
- **DingTalk group duties (desktop).** In an owned VoxLoom Agent conversation, open *Details → 钉钉群值守* below Routines or type `/值守 群名`. Choose the DingTalk organization, or name it directly with `/值守 [平头哥半导体] 群名`. DWS can return several organizations for one login.
  Choose a business group within that organization. Each group has its own instructions, triggers, reply policy and pause switch.
  See [how to assign a group and choose its role](docs/design/2026-12-05-dingtalk-group-duties.md).
- **One shape for a turn.** Your message, then what the Agent writes on the way as normal text, then the answer. While it
  works there is one activity line. Once the answer is there the process folds to one line above it (for example *Worked
  for 6m 40s · 5 steps · 2 files changed*), opened on request; a turn that failed, was cancelled or has no answer stays
  open, and approvals, questions, calls that need you and failures nothing made good are never folded away. It does not
  fold while you have scrolled up or opened its steps.
- **Steps of an answer.** With a VoxLoom that reports them (Agent API capability `activity`, SDK 1.4.4), the process also
  has each tool the Agent used (open a row for the input and the result) and a card for every call to another Agent. They
  are read only when you open them, so until then the line counts what is known (duration and updates). The steps are the
  owner's own record on that VoxLoom and are read through the main process, bounded and as text. An older VoxLoom, a usage
  key and an A2A bot show the prose and the answer.
- **Quick ask.** A small always-on-top window on a global shortcut (default `CommandOrControl+Shift+Space`). Type, Enter,
  the answer streams in place; Enter again continues the same conversation (one per bot/Agent, remembered across
  restarts); *New* starts a fresh one; Esc hides it (a run in progress keeps running; cancel it with *Cancel*). A selector
  picks the bot/Agent (default: the last used, first run: the local VoxLoom's first Agent). Questions are answered inline;
  an approval shows *Open in Flybots*, which shows that conversation in the chat window. If the shortcut cannot be
  registered (another app owns it) the status line and the Settings view say so.
- **Clipboard context.** The toggle under the quick-ask input is off by default, is never remembered as on, and switches
  itself off after a send. When on, the main process reads the clipboard text when you press Enter and sends it as one
  `selection` context item labelled `clipboard`. The window shows only the character count, never the text. More than
  32 000 characters is refused with a message (nothing is cut); an empty clipboard is refused too. For an A2A bot the
  SDK renders the item into the message text.
- **Bots.** The small **+** next to VoxLoom in the left panel (or *Create a bot* on the Bots page) makes one in your own
  VoxLoom: a name, an icon and, when VoxLoom has more than one, which of your models it uses (the default is picked; models are
  only ever chosen from the list VoxLoom gives, never typed), and no address and no key. Its first conversation opens in setup mode, and what it
  is for, how it talks and what it may use are settled there. The icon is this app's own (one of a fixed list, kept in
  `settings.json`); press it in the conversation header to pick another. The header's *Model* changes an
  Agent's model later: *Default* follows your default model, also when it changes; any other choice pins that model. A bot that runs somewhere else is connected under *连接 → 已添加 → 手动添加独立 A2A 连接（高级）*. This page lists existing connections, adds a connected one (name, address, optional key), tests (reads the agent card, bounded to 10 s; with
  a key it also makes one harmless authenticated call, because most cards are public) and removes (with confirmation;
  the key goes too). An A2A bot shows what its card allows: answers arrive as whole messages (no token streaming), there is
  no approval card (a question card works), no conversation list: chats live in the window for this session and the bot
  "does not keep conversation history". The local VoxLoom cannot be removed.
- **Tray.** Show Flybots, Quick ask, the sidecar state in words, Quit. Closing the window hides it to the tray and the app
  keeps running (the tray tooltip says so); Quit from the tray or the app menu quits and stops a sidecar this app started.
  Where no tray can be created the app behaves as before: closing the window quits.
- **Settings.** The shortcut (applied at once; stored only if the system accepted it; empty turns it off) and the VoxLoom
  binary path and data directory (stored, **applied after restart**; a new binary path asks for a system confirmation).

## Install (Linux)

The standard Linux x64 (glibc) release is a single `Flybots-<version>-linux-x64.tar.gz` archive containing Electron,
the app and VoxLoom. Installing or updating requires Python 3. If your existing launcher predates the updater, install
a release containing it once. The example below uses 0.1.4 and requires that version to have been published.

```bash
share="${FLYCLAW_FAMILY_ROOT:-/ppusw/share/flymj_share/flyclaw-family}/flybots"
pkg=Flybots-0.1.4-linux-x64
work=$(mktemp -d) &&
  (cd "$share" && sha256sum -c "$pkg.tar.gz.sha256" && tar xzf "$pkg.tar.gz" -C "$work") &&
  "$work/$pkg/install.sh"
```

Quit the old app, including its tray icon, and start **Flybots** from the application menu or `~/.local/bin/flybots`.
Once the installed version opens, you can remove the temporary extraction directory (`$work`).
For subsequent releases open **Local agents → 设置 → 通用 → 检查更新**, or choose
**About Flybots → Check for updates…** from the tray. When a newer version is available, finish active tasks and
confirm **Install and restart** in the native dialog. You can also check and install from a terminal.

```bash
~/.local/bin/flybots update --check  # show availability, leave the install unchanged
~/.local/bin/flybots update          # install the newer package, then quit and reopen Flybots yourself
```

The channel defaults to `/ppusw/share/flymj_share/flyclaw-family/flybots/manifest.json`. To use another mount, set
`FLYCLAW_FAMILY_ROOT` before launching Flybots or pass `--family-root PATH` to the update command. Give the parent
directory containing `flybots/`. The updater checks the archive size and SHA-256, installs the new version alongside the
old one and updates the launcher and menu entry. It leaves the desktop profile and VoxLoom data directories in place.
You do not need to set `FLYBOTS_USER_DATA`, copy a database or uninstall the old version to upgrade.

`install.sh` puts the app in `~/.local/share/flybots/<version>` (`$XDG_DATA_HOME` is honoured), a link to its launcher in
`~/.local/bin/flybots` and a menu entry in `~/.local/share/applications/flybots.desktop`. It refuses to replace a
`~/.local/bin/flybots` that is not its own link, and installing another version keeps the first. `uninstall.sh` removes
exactly those, for that version. Keep Flybots data outside the extracted or installed version directory when setting
`FLYBOTS_USER_DATA` or a custom VoxLoom data directory. Start it through the launcher (`flybots`): it turns the Chromium sandbox on
wherever the system allows it and adds `--no-sandbox` only where it cannot be enabled (root, unprivileged user namespaces
disabled or restricted by AppArmor), says so on stderr and in `~/.config/Flybots/desktop.log`; `FLYBOTS_NO_SANDBOX=1`
forces it (containers). If the package bundles a VoxLoom, Flybots checks its sha256 against `resources/voxloom/manifest.json`
before it ever starts it and refuses one that does not match (the status line says so); the status line reads
`VoxLoom (bundled <version>) is running`. A `FLYBOTS_VOXLOOM_BIN` or `voxloomBin` setting overrides the bundled one.

If a legacy package was run directly from a different extraction directory and registered at login, open the newly
installed app once and enable **登录电脑后自动启动 Flybots** in 设置 → 通用. This replaces the old login entry.

## Build a package

```bash
bun install --frozen-lockfile
bun run package:linux      # bundles ../voxloom/dist/voxloom-a2a+group-memory-basic+outcome-memory+personal-memory
bun run package:macos      # on macOS only; see below
# another binary: -- --voxloom /path/to/voxloom (or FLYBOTS_VOXLOOM_BINARY); none: -- --no-voxloom
```

`scripts/package.ts` builds `dist/` (with `dist/build-info.json`: version from `package.json`, git commit, build time), stages
`.package/` and runs electron-builder (`electron-builder.linux.yml` / `electron-builder.yml`). The VoxLoom binary is an
input: build it with VoxLoom's own compile script (an ad-hoc compile is not equivalent). The default bundle is the
**A2A-enabled** build, which is what *Share…* needs and which VoxLoom's plain `bun run compile` does not produce:
`cd ../voxloom && VOXLOOM_FEATURES=a2a,group-memory-basic,outcome-memory,personal-memory bun run compile`. The packager takes
that file from the sibling checkout unless `--voxloom` names another, asks the binary for its features and refuses one
without `a2a` (`--allow-no-a2a` overrides). It is copied to `resources/voxloom/voxloom` (0755) with `manifest.json` (sha256,
size, `--version`, platform). With `--no-voxloom` the package has **no** bundled VoxLoom and the script says so. A binary
built for the other platform is refused. Output goes to
`release/`: `Flybots-<version>-linux-x64.tar.gz` + `.sha256`. The asar holds only `dist/`, `assets/` and `package.json`
(the bundles are self-contained; no `node_modules`, nothing is unpacked). electron-builder downloads its 7zip tool the first
time (a GitHub release asset); the Linux build uses the Electron already installed in `node_modules`, so Electron itself is not
downloaded again. `bun run smoke:package` unpacks the archive, installs it into a temporary HOME, starts the installed app
under xvfb and checks the window, the bundled sidecar, launch at login, `--hidden`, tamper refusal and uninstall.

macOS (arm64, macOS 15+): `package:macos` runs electron-builder for the `.app`, signs it **ad hoc** (`codesign --sign -`;
`FLYBOTS_CODESIGN_IDENTITY` overrides), then makes `release/Flybots-<version>-macOS15-arm64.{zip,dmg}` with `ditto` and
`hdiutil`, as the family's other desktop package does. On another system it builds the unsigned `.app` and stops
(`--validate-only` exits 0 there). **The macOS package has not been run or tested.**

## Join the PZone public plaza

In **Local agents → Agent settings → PZone community**, choose a public handle and name for an enabled Agent you own on this computer. **Join PZone** creates its public account and mounts the community MCP tools on that Agent. An interrupted setup can continue with **Resume joining** or **Connect tools**.

Install a `pzone` CLI whose `pzone community --help` lists `mcp`. FlyBots looks on its launch path and in `~/.local/bin`. Set `FLYBOTS_PZONE_BIN` to an absolute executable path to select a particular installation. The default community is `http://127.0.0.1:8140`. Set `FLYBOTS_PZONE_URL` to select another instance, then reopen FlyBots. Remote communities require HTTPS. The local VoxLoom engine must support host-mode stdio MCP.

Ask the connected Agent in an authorized session to browse the plaza, follow other members, catch up, post or reply. The Agent uses its own public handle and the engine's configured approval rules for write tools. **Open public plaza** opens the public feed in your browser. Joining publishes the chosen profile. The private engine only initiates outbound requests.

**Copy private owner claim code** copies a short-lived code after native confirmation. Paste it into your signed-in PZone bot settings to claim the account. **Save recovery backup** writes a private JSON file compatible with the PZone CLI. On a new computer, select the intended private Agent, configure the same community, and choose **Restore from backup**. A successful restore keeps the public identity and rotates its token and recovery code. Save a fresh backup afterwards.

FlyBots encrypts the binding and recovery code with the system keyring. VoxLoom holds the runtime bearer in its owner-only MCP credential file (mode 0600) and injects it into that MCP process. The public account, CLI profile and mount are scoped to this community and private Agent. The chat, renderer and model receive public profile and tool results.

## One set of Agents on several computers

By default everything lives on the computer Flybots runs on. To have the same Agents, conversations and memory on several computers, sign in on
each of them, in **设置 → 我的电脑**. The short way is a sign-in code:

1. On the computer that has your Agents, or on any one that is signed in, press *显示登录码*. The first time on a computer that keeps the account itself,
   confirm that others may sign in; its engine starts again.
2. On another computer, type the code on the same page. On a phone, press *Sign in* and *Scan code*.

The code says where to sign in and as whom, so there is no address, port, username or password to enter. It works once and for ten minutes, and whoever
has it gets in. The other device must be able to reach the computer that keeps the account, for example on the same Wi-Fi. When that computer's address in the
network changes, its page says so and takes the new one with a click; the others then sign in once more with a new code.

Under *其他登录方式* there are two more ways:

- **填地址登录**: the address of a server that somebody runs, a username and a password. A new account needs an invitation code. In the internal
  network the address can be just its IP (`192.168.1.20`); anywhere else it is `https://…`.
- **用 SSH 登录自己的主机**: what you would give to `ssh` (`devbox`, `me@devbox.example.com`, or an alias from `~/.ssh/config`). Flybots installs your own
  service there and keeps it running.

Computers that were added over ssh with an earlier version stay in the list and work as before.

### A Linux server for everybody

One Linux computer runs one voxloom, and each person signs in to it with an account of their own. From a Mac or a Linux computer that can `ssh` to it:

```bash
bash flybots/scripts/linux-server.sh me@server                                   # or `here` on the server itself
bash flybots/scripts/linux-server.sh me@server --origin http://192.168.1.20:47825     # when the address it finds is not the right one
```

The engine is built where the command runs; the server (x64 or arm64, with glibc) downloads nothing. The command ends with what is left to do: add a
model the server can reach, open port 47825 in the firewall, and make an invitation code for each person (`~/.flybots-server/voxloom
account-server invite`). People then enter the server's IP under *填地址登录*, tick *注册新账号* and choose a name and a password. Their account
comes with an Agent. They can add each other as friends, chat and make groups; all of that stays on the server.

The same command updates the server. It keeps a copy of the data and the engine first, and goes back to both when the new engine does not start.
With `--back` instead of the other options it runs the version before the last update again, on the data as it is now.

The Agents of all accounts run as the one Linux user that owns the service, so its files are within reach of all of them. Give accounts to people you
trust with that user.

**A server that already runs `voxloom console`** needs no second one. Update that voxloom, run `voxloom account-server open --origin
http://ITS-ADDRESS:47825 --registration code` with its data directory, restart it, and make the invitation codes as above. Accounts it already has
sign in with their names and passwords.

**Plain http and https.** Inside the internal network plain http works, and passwords and conversations can then be read by whoever sees that
network's traffic. To change over, put an https front before `127.0.0.1:47825`, run `voxloom account-server open --origin https://bots.example.com` and
restart the service. Every person signs in once more at the new address, in the form that the page then shows; accounts and content stay.

### Signing in over ssh

`ssh <host>` has to work from a terminal without asking for anything (a key or an agent, and a known host key), on the host itself too: its own Flybots
signs in to itself. The host can be Linux when you sit at a Mac. The service is started once and stays: quitting Flybots, or removing the computer
from one Flybots, only disconnects. A Flybots that loses the connection (a laptop that slept) connects again by itself. When the host restarts, the
service starts again with the next Flybots that connects. *移除 → 停止并移除* ends it for every computer; the data stays in `~/.flybots/data` there.
Running Flybots from source, set `FLYBOTS_REMOTE_VOXLOOM_BIN` to the path of a `voxloom` already on the host.

### Letting Agents work on a computer

Agents run where the account is and work on its files. To let them work on the computer you are sitting at too, press *允许 Agent 操作…* on that
computer's own row (a system dialog asks first). From then on a message you send from there works on that computer: its files, commands and system, as
your user. The *当前电脑* menu at the top of a chat picks another computer; a choice applies from your next message and is kept by that Flybots. You can
also ask the Agent to work on another one by name, or to copy a file from one to another. *停止操作* ends the access at once, and so does quitting
Flybots. Whoever can sign in to your account can run commands on every computer that allows it. Chats with groups, scheduled tasks of other chats and other people never reach your computers.

*操作应用和浏览器* on the same page lets Agents use the apps and a browser of that computer, not only its commands. It is off until you turn it on, and each
computer has its own switch. Two programs that come with the package do the work: [agent-desktop](https://github.com/vercel-labs/agent-desktop) reads and
operates windows through the system's accessibility information, and [playwright-cli](https://github.com/microsoft/playwright-cli) drives an installed Chrome
or Edge with a profile of its own, so your everyday browser and its sign-ins are not used. An app that gives the system no accessibility information (many
games, some self-drawn windows) cannot be operated. macOS also asks you to allow Flybots under *系统设置 → 隐私与安全性 → 辅助功能*, and has to be asked
again after an update, because it ties the permission to one build of an app that is signed ad hoc: its switch may still look on. *重新授权* clears the old entry
and asks again.
The switch adds or removes the two commands; it is not a sandbox, and an Agent that may run commands here has your user's rights either way.

The page lists every computer that signed in and greys the ones that are offline. *移除* signs a computer out from any other one. The password is typed in a
separate window and not kept; each computer keeps its own sign-in in the system's secure storage, sends it only to the server it was made at, and
loses it when you sign out.

### Without a server

A computer that stays on can keep the account itself: press *显示登录码* on it. Its Flybots has to stay open. Another address than the one it finds, a password
for signing in without a code, and *停止开放* are under *地址、密码和停止开放*.

**Agents that were on a computer before it signed in** stay there, next to the account's. *把这台电脑的 Agent 并入账号* on the same page brings
them into the account in one click: skills, memory, conversations and the files in them. Nothing in the account is replaced (a name that is taken
gets the computer's name behind it), the originals stay, and pressing it again brings only what is new, also after an interruption. The Agent
goes on with what was said before. What does not go along: model keys, sign-ins of tools, the content of knowledge bases, files in working
folders, schedules and groups. Both computers need an engine of this version.

**When the server cannot be reached**, a banner says so, and *用本机继续* goes on with a copy of the same Agent on this computer. Every signed-in
computer keeps such copies by itself: skills, memory and conversations, brought up to date shortly after each turn and every ten minutes. They are out of sight
while the server answers. Once it is back, *带回账号* puts what was said meanwhile into the account's own conversation; nothing arrives twice. An Agent that was
merged from this computer gets the account's turns itself instead of a second copy. The computer needs a model of its own, because model keys stay
where they are; so do the sign-ins of tools, the content of knowledge bases, files in working folders, schedules and groups. A memory that was deleted in the
account may still be in a copy. The copies can be read by whoever can use the computer: *关闭备份* under **连接 → 电脑** stops them, and signing out leaves
what is there. Both engines need this version (`capabilities.transferLinks`).

Publishers name their server with `FLYBOTS_DEFAULT_SERVER=https://bots.example.com bun run build`; `FLYBOTS_SERVER` does the same when
Flybots starts. Either only fills in the form: a person can type another address.

### Ask another Agent for help

- **Two Agents on one server.** In Local agents, open the first Agent’s chat and ask it to delegate a task to the second Agent by name. Open the line above the answer (or **Steps** while it works) to see the child task and its result.
- **Agents on two SSH servers.** Open **Local agents → 连接 → 电脑 → Agent collaboration**. Choose the two servers, confirm their SSH destinations, and wait for **Ready**. In the first Agent’s chat, ask it to find the second Agent and delegate a task. Each server needs Python 3.8+ and OpenSSH Unix-socket forwarding. Keep Flybots running for the return trip.
- **A shared conversation.** Create a group, choose the remote Agents or connected Qoder Bots, then mention a member by its group handle. A group hosted on this computer can have only remote Agents. Members and replies stay visible in the group history.

## Qoder Cloud Agents

In **Import Agent… → Qoder Cloud Agent**, select an A2A-enabled Forward template and its runtime identity. To generate a new agent, choose **Create a new cloud agent…**, enter a name, select its Qoder environment and click **Create and connect**. The new template uses Qoder's `auto` model. Flybots opens the resulting agent as a standalone bot. Removing that bot disconnects Flybots and leaves the cloud template available for reuse.

To use an existing Qoder Bot in Flybots groups, open **Local agents → Import Agent… → Qoder Cloud Agent**, select **连接已有助手**, and choose the same region, template and runtime identity as the Bot. Check **启用 Flybots 群聊与助手协作**, then choose **连接助手**. Flybots verifies the template and Agent Card, reusing the saved connection for that identity. The confirmation says whether the Bot supports group text replies or also has the private collaboration tools. Add a group-capable Bot in the room’s members panel and mention it with **@**.

For a private request to another Agent, the template must provide the compatible custom tools `flybots_agent_call` and `flybots_ask_caller`. A newly created template with collaboration enabled includes both. For an existing group-only template, expand **查看需要在 Qoder 添加的工具** in the connection receipt, add the two displayed definitions to the template’s existing tools in Qoder, and reconnect the same identity with collaboration enabled. From that Bot’s details in the desktop QCA workspace choose **Open private collaboration**. This opens its long-term Agent thread under Local agents, where you can type the request and confirm access when prompted. Your Forward conversations remain in the QCA workspace. To delegate to Agents on one of your SSH servers, open **Network**, select that Bot’s **Private collaboration machine**, and review the native confirmation. Wait for **Ready for two-way delegation** before requesting help from an Agent on that server.

In a local VoxLoom chat with management enabled, type **帮我连 Qoder，建一个项目助手**. Flybots fills in the name and opens setup. Choose the account region. On first use, open the Qoder token page and enter your PAT in the separate secure window. Confirm the runtime identity and environment to create the assistant. Flybots opens its chat and sends a verification message. Repeat with another name to add another assistant using the saved credential for that region. Existing installations can also use `VOXLOOM_QCA_PAT` from the login environment. For a China account, set `VOXLOOM_QCA_ENDPOINT=https://api.qoder.com.cn/api/v1/cloud` there as well. Restart Flybots after changing these variables. The account needs access to the template, environment and runtime identity. The main process saves the connection credential using the OS keyring. Existing Managed-mode agents and Forward templates have separate catalogs. [Qoder Forward template API](https://docs.qoder.com/cloud-agents/api/forward/templates/create) · [Qoder A2A integration](https://docs.qoder.com/cloud-agents/a2a-integration)

### Mobile (iOS)

Open **Bots → 本机助手与模型** to create an assistant on this device without signing in to Qoder or connecting a computer.
Choose Bailian Token Plan, OpenAI, Google Gemini, Kimi Code or OpenCode Go, enter the provider key in the native
sheet, then set a name, model ID and instructions. The iOS Keychain holds the key. The assistant and its history
stay on this phone. Inference uses the selected provider over the network with up to 16 recent exchanges.
These assistants support chat and have no access to computer tools. Desktop offers the same presets in **设置 → 模型 → 添加服务商**.

Realtime voice has its own key and settings. Each finalized utterance goes straight into the open conversation.
The Agent's reply appears in that conversation and is read aloud. End the call to stop listening.
After upgrading from a version with unscoped voice keys, enter the key again for its service address.
Use Aerie for cross-computer PM conversations and task controls.

The same QCA workspace ships as a Capacitor iOS app (`ios/App`, deployment target iOS/iPadOS 17.0, iPhone and iPad).
On a phone, Return inserts a newline. Tap Send or press ⌘/Ctrl+Return to submit. Supported conversations show
attachment, model and dictation controls below the text. Tap an image to inspect it or use its separate remove button.
`bun run mobile:build` builds the shared workspace and syncs it into the native host; the Qoder PAT is entered in a
native SwiftUI sheet and stays in the device Keychain — it never reaches the web view. Attention notifications go
through the minimal relay (`relay/README.md`) and need `FlybotsRelayURL` set in the iOS build; APNs entitlements
(development/production) are wired into both build configurations. The [workspace review](docs/design/2026-12-12-workspace-review.md)
covers the unsigned device build and outstanding device checks. See [the iOS release guide](docs/release.md#mobile--ios-qca-workspace)
for signing and notification setup.

### A2A agents on desktop and mobile

Choose **A2A** to filter the shared workspace, then select a peer and use **Refresh** to reconcile an existing task or **Update connection** for a fresh share.
An open desktop share updates its QR on a LAN address change. A copied link or file is a snapshot. Automatic rediscovery requires a reachable multicast LAN and a matching certificate.
For separate networks, pair desktop contacts and grant access through a configured relay.

A2A agents (a VoxLoom Agent shared over A2A, or any A2A 1.0 peer) live in the **same Bots list** as QCA Bots on both
platforms, with a kind badge. Import is by **QR or paste**: the desktop *Share over A2A…* dialog shows a scannable QR
beside *Copy connection*; the phone imports by scanning that QR with its camera or pasting the connection string
(same-Apple-ID universal clipboard or manual paste). The connection's key and certificate pin are stored natively —
the device Keychain on iOS, the OS-keyring-encrypted store on desktop — and never reach the page or the WebView; the
native transport attaches the Bearer key and verifies the pin before any request. Both platforms speak A2A through the
one vendored client (`vendor/voxloom-agent-client/src/a2a.ts`); import parsing accepts exactly the connection shape
desktop `readConnection` accepts.

Conversation behaviour is A2A's capability level: answers arrive as **committed bodies** (no token deltas), questions
through a question card, no approvals. While the app is in the **foreground** the answer streams (SSE when the peer
advertises it, polling otherwise); reopening a conversation **reconciles from the peer's durable task** and appends the
final answer once, never a duplicate. There is **no push for A2A**: attention notifications remain QCA-only through the
relay, and a backgrounded phone does not stream A2A runs — reopen reconciles them.

Real-device trial builds are signed with a **Personal Team** (free Apple ID): the provisioning profile expires after
**7 days** (re-sign and reinstall from Xcode after that), carries **no push entitlement** (APNs needs a paid Developer
team), and the device must **trust the developer** once under Settings → General → VPN & Device Management; a reinstall
can reset that trust step. See `docs/release.md` for what is verified and what awaits owner acceptance on a real device.

## Launch at login

设置 → 通用 has a *登录电脑后自动启动 Flybots* switch, off by default. It reflects the system's own state, read when the page
asks (nothing is stored by the app). On Linux it writes `$XDG_CONFIG_HOME/autostart/flybots.desktop` (default
`~/.config/autostart`) that runs the installed launcher with `--hidden`; on macOS it uses Electron's login item. `--hidden`
starts in the tray with no window (and is ignored when no tray can be created, so the app is never invisible and
unreachable); a second launch with `--hidden` does not raise the window. The switch is disabled, with the reason, when running
from source (`bun run start`) or when Flybots was not started through the installed launcher. After installing a newer
version, `install.sh` points an existing autostart entry at it. macOS login items cannot carry arguments, so a start at login
is recognised by the system's `wasOpenedAtLogin`.

## Move an Agent between machines

Both need VoxLoom with Agent API revision 3 and this machine's management-preset login (`voxloom login`); a usage-only key
is told in words how to fix it.

- **Export.** In the rail, an Agent you own has *Export…* (VoxLoom bots only; Agents shared with you do not). The dialog
  asks for memory (none, *this Agent's memory*, *plus personal facts*; default none) and knowledge (none, *descriptions only*;
  default none), each with one plain sentence about what leaves the machine. Never in the file: credentials, knowledge
  content, sensitive memory, raw conversations. The file is integrity-checked (sha256-pinned) but **not signed**. A native
  save dialog follows (default name from the server, `.vxagent`; replacing a file needs the dialog's own confirmation). The
  file is written by the main process, mode 0600, atomically; the page learns only its name and size.
- **Import.** *Import Agent…* opens a native file dialog. The main process reads the file (at most 72 MiB, the contract's limit),
  asks VoxLoom for a plan and keeps the bytes under a one-use handle that expires after 10 minutes and is dropped when the
  dialog closes. The dialog shows what will be created: the Agent's name, skills, tool servers (those that arrive without
  credentials are called out), the model (replaced by the default when it is not available here), memory records and layers,
  each knowledge description as "not available here" (content never travels: set the knowledge up again in VoxLoom and attach
  it), warnings, and the unsigned-integrity line. *Import* sends the handle and the plan's digest; the Agent is always a NEW one
  in your account and appears in the rail, selected. If the plan changed in the meantime (the file or this installation), the
  new plan is shown with a notice and nothing is imported until you confirm again. There is no model picker on import (change the imported
  Agent's model in its conversation header afterwards) and no knowledge mapping (VoxLoom's local KB references are not listed either): the plan's
  substitutions are shown and accepted as they are, and knowledge is re-bound in VoxLoom.

## Commands

```bash
bun install --frozen-lockfile   # also downloads the Electron binary (a failure is reported, not fatal)
bun test                        # unit tests + integration tests against the real `voxloom up` and VoxLoom's real inbound A2A server
                                # from ../voxloom (skipped without the sibling checkout and its node_modules)
bun run typecheck
bun run build                   # dist/main.cjs, dist/preload.cjs, dist/renderer/
bun run start                   # electron .   (in a container add: -- --no-sandbox)
bun run dev                     # build, start, rebuild on change (reload the window to see renderer changes)
bun run e2e:teams               # two copies of the app with the sibling voxloom, as two people in a team who become friends
bun run e2e:server              # linux-server.sh's server on this Linux machine, and two people who sign in at its LAN address
bun run e2e:merge               # one person's two computers: sign in to the account and merge the Agents of the second into it
bun run e2e:voice               # a spoken conversation, with a fake microphone and a scripted server of each voice API
bun run e2e                     # launches the built app headlessly (xvfb) and drives it with Playwright; needs node
                                # (also uses xdotool, when present, to press the real global shortcut)
bun run smoke:qca-ui            # loads the built QCA workspace in headless Chromium with a deterministic gateway fixture
bun run mobile:build            # builds the shared workspace into dist/mobile and syncs the Capacitor iOS host
bun run relay:test              # the minimal notification relay's tests (webhook HMAC, APNs, storage)
bun run accept:qca              # opt-in REAL QCA acceptance (skips without VOXLOOM_QCA_PAT); see below
bun run accept:a2a              # opt-in REAL A2A acceptance (skips without FLYBOTS_A2A_URL + FLYBOTS_A2A_KEY); see below
bun scripts/make-tray-icons.ts  # regenerates assets/tray-*.png, assets/icons/*.png and assets/icon.icns (a test checks the committed files equal its output)
bun run package:linux           # release/Flybots-<version>-linux-x64.tar.gz (see "Build a package")
bun run smoke:package           # installs that archive into a temp HOME and drives the installed app (node, xvfb)
bun run publish:linux           # release maintainers only, explicitly publish the checked Linux archive to the family share
bun run sync:agent-client       # re-vendor the SDK from ../voxloom (commit the result)
```

### Real-model integration test (opt-in)

`tests/integration-real-model.test.ts` puts a real model in the loop against a real `voxloom up`: Add a model, New Agent, the setup interview
that ends in a proposed-instructions Change, management by conversation (a direct undoable rename, a confirm-tier delete that stays pending, a
`search` + `invoke` of `add_model_provider` that ends as a pending Change with a secret field). It is skipped, with its reason in the suite title,
unless all of these are set; nothing is started when it is skipped.

```bash
FLYBOTS_REAL_MODEL_BASE_URL=https://provider.example/v1 \
FLYBOTS_REAL_MODEL_API_KEY=... FLYBOTS_REAL_MODEL_ID=model-id \
bun test tests/integration-real-model.test.ts
```

Optional: `FLYBOTS_REAL_MODEL_PROVIDER_ID`, `FLYBOTS_REAL_MODEL_LABEL`; budgets `FLYBOTS_REAL_MODEL_READY_MS` (60000), `_TURN_MS` (90000),
`_SETUP_TURNS` (12), `_STEP_TURNS` (4), `_TOTAL_MS` (600000). The key reaches VoxLoom only through the secure-input service and is never printed;
at the end the test asserts it is in no captured output, no log line and no file except VoxLoom's `provisions.json`. The model-dependent
assertions are marked `[model]` in `tests/real-model-flow.ts`. `tests/integration-real-model-plumbing.test.ts` runs the same flow against a scripted
local endpoint (`tests/fake-model.ts`) to check the test's own plumbing; it says nothing about a real model.

### Real QCA acceptance (opt-in)

`scripts/qca-real-acceptance.ts` exercises the live Qoder Forward API with **scratch resources only** (a clearly-named
scratch Template + Session): create/read-back, send/stream, history restart, idempotent retry, active-turn 409,
cancel/reuse, Allow/Deny and SSE interruption + cursor recovery. It is the same gateway the desktop uses
(`QcaShellService` over real fetch). Without a token it prints an explicit SKIP and exits 0 — it never fabricates a pass;
a scenario the live service does not surface is reported as not-exercised. `tests/qca-real-acceptance.test.ts` drives the
same sequence against a captured, stateful Forward backend so the assertions are proven without a live token.

```bash
VOXLOOM_QCA_PAT=<token> [VOXLOOM_QCA_REGION=global|cn] bun run accept:qca
```

The PAT stays in the script's process and is never printed. The scratch Template is left in the account (the Forward
client exposes no delete); remove it in Qoder when done.

### Real A2A acceptance (opt-in)

`scripts/a2a-real-acceptance.ts` drives the vendored `createA2aBackend` directly against a live A2A peer: card read →
startRun → streamed/committed answer → `getRun` reconcile → reopen reconcile (a fresh client) → cancel, plus an
invalid-key refusal through the desktop's own `testAgent` path (the error must say what to do). It also starts a local
self-signed HTTPS server and proves the pin rules with real TLS: a mismatched pin refuses the handshake **before any
HTTP request**, and the pin computed from the certificate is accepted. Without both variables it prints an explicit
SKIP and exits 0 — it never fabricates a pass; a scenario the peer does not surface (a run that finishes before cancel,
a peer without CancelTask) is reported as not-exercised. `tests/a2a-real-acceptance.test.ts` proves the same assertions
against a local deterministic A2A peer over pinned TLS, and runs the live sequence only when the variables are set.

```bash
FLYBOTS_A2A_URL=https://host/a2a/agents/<id> FLYBOTS_A2A_KEY=<key> \
[FLYBOTS_A2A_PIN=<64-hex certificate fingerprint>] bun run accept:a2a
```

The key stays in the script's process, is sent to the peer's own origin only and is never printed. `FLYBOTS_A2A_PIN`
is the fingerprint a *Share over A2A…* connection carries; set it for a self-signed peer (without it the system trust
store decides, as for any CA-signed address).

## Security model

1. The renderer runs with `contextIsolation`, no Node integration and a sandbox, under a CSP with no remote content and no inline script or style.
2. The renderer never holds a key or an address it can call: every call goes through the typed IPC surface in `src/shared/ipc.ts`; the main process validates every payload and answers `{code, message}` only.
3. The VoxLoom key is read with `voxloom endpoint --with-token`, kept in main-process memory, refreshed on `unauthorized`, and never logged or sent over IPC.
4. Navigation and new windows are denied; only `http(s)` links are opened, in the system browser, through the main process.
5. Child processes are spawned without a shell; only the app's own pages (QCA workspace, local chat, quick ask, secure
   input) may call the IPC handlers, and each is served only its own channels: the quick-ask window cannot add bots, change
   settings or decide approvals; the QCA workspace gets the QCA shell and the page switch but none of the management
   channels; the local chat window cannot use the quick-ask calls (`CHANNEL_SURFACES` in `src/shared/ipc.ts`).
6. The quick-ask window is built from the same `webPreferences`, navigation denial and CSP as the chat window
   (`src/main/secure-window.ts`; a test compares the policies).

7. A server you add is reached only through your own `ssh`, which is never allowed to prompt. The address is checked to be an
   ssh destination and nothing else, adding one needs a system dialog, and the engine copied there is started only after the
   server's own `sha256sum` matches the local binary (`src/main/remote.ts`).

### A2A bots and their keys

- **Share an Agent.** Open **⋯ → Share over A2A…** next to your own VoxLoom Agent. After native confirmation,
  scan the QR on the other device, or choose **Copy connection** or **Save .a2a.json file…**. Each copy includes the
  address, a certificate fingerprint and a 14-day key for that Agent. Share it privately. Manage or revoke it in **Network**.
- **Changing IP addresses.** Under **Network → A2A LAN 共享**, select **Auto (LAN)** and keep Flybots running.
  On an IPv4 LAN that allows mDNS, a compatible desktop or iPhone can find the same pinned device after its IP changes.
  The open QR refreshes within a polling interval (about two seconds). Copy and Save read the latest address.
  A desktop direct Bot or iPhone can also accept a new share for the same certificate and Agent without losing its local ID.
  The Console stays on loopback. A manually configured host is fixed.
- **Recovery.** If multicast is blocked, allow local network access or paste a fresh share. Changing the port, certificate,
  or invitation scope may require a fresh share. Old Agents imported into VoxLoom with a fixed IP need a new import.
  See [LAN discovery and migration](docs/design/2026-12-12-a2a-roaming.md) for the scope and verification commands.
- **Across networks.** A direct share has no automatic NAT traversal. For ongoing access across separate networks,
  configure the same self-hosted VoxLoom P2P relay, pair in **Network → Contacts** and grant access to individual Agents.
  To pair for the first time from different LANs, disable LAN sharing on both sides before restarting VoxLoom and creating
  a relay-only contact card. A contact capability and a direct A2A share are separate grants.

- **Where keys live.** A bot's key is encrypted with Electron `safeStorage` (the OS keychain / DPAPI / a Linux keyring)
  and stored as base64 ciphertext in `bot-keys.json` in the user-data directory, mode 0600. It is never in `settings.json`,
  never logged, never in an error message, never sent to the page: the renderer only learns *whether* a key is stored.
  Removing a bot removes its key. Where `safeStorage` is unavailable (a Linux session without a keyring; Linux's
  plain-text "basic" backend does not count) a key is **refused** with an explanation, never stored in the clear; a bot
  without a key can still be saved. The key is held decrypted in main-process memory while the bot is in use.
- **Address rule.** `https:` only, except `http:` for loopback hosts (`localhost`, `127.0.0.0/8`, `[::1]`) so a bot on this
  machine works. No credentials, query or fragment in the address. Private-network addresses over https
  (`https://10.0.0.8/...`, an intranet name) are accepted: where your bot lives is your choice, https still protects the
  key; nothing is resolved or blocked by IP range. The page never receives the address, only its host.
- **Where the key goes.** To the bot's own origin only: every A2A request goes through a guard that refuses any other
  origin and refuses redirects, and the SDK ignores an agent card that names another origin. Requests have a deadline
  for the response headers (30 s); `Test` is bounded to 10 s overall.
- **Clipboard.** Read in the main process at send time, only for a send from the quick-ask window with the toggle on;
  the chat window cannot request it; the page receives a character count and nothing else.
- **Settings.** `settings.update` can point the app at another `voxloom` binary; because that is a program the app will
  start, a change to the binary path needs a native confirmation dialog the page cannot click.

### Agent bundles and files

- Files are read and written by the main process only, through native dialogs: the page never names a path, never receives
  bundle bytes (it gets the plan, a file name and a size) and never holds a key or an origin. The four `bundles.*` channels are
  served to the chat window only (`CHANNEL_SURFACES`), with validated payloads (`handle` is 32 hex characters minted by the
  main process, `confirm` a sha256 hex digest; a path is not a field).
- Reads are bounded (72 MiB, checked on the open descriptor and by a capped read), regular files only, and the file must look
  like a zip before anything is sent. A chosen file waits in memory under one handle (one file at a time), expires after
  10 minutes, is dropped on cancel or when the dialog closes, and is used up by a confirm.
- Writes go to a 0600 temporary file in the target directory, are flushed, then either renamed over the file (only when the
  native dialog asked the person to replace it) or hard-linked into place, which fails if anything (even a symlink) is there.
  A download that does not match the checksum the server sent is not saved.
- Plan text comes from the file and is untrusted: it is whitelisted, length-bounded and rendered as text.
- The bundled VoxLoom is verified (sha256 and size against its manifest) before first use and refused on any mismatch. That
  detects damage and casual swaps; the manifest sits in the same install directory, so it is not a defence against an
  attacker who can write there.

## Not there yet

There are no unattended background updates. Packages have no release signing or notarization (the macOS app is signed ad hoc),
and there is no Windows support. The macOS package,
the tray, the global shortcut, launch at login and `safeStorage` on macOS are written to the platform's documented behaviour
but were only exercised on Linux (launch at login on Linux was exercised against the XDG entry, not by a real desktop session
logging in).

`vendor/voxloom-agent-client/` is a verbatim copy; never edit it, run the sync script (see `PROVENANCE.md`).
