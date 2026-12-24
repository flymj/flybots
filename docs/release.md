# Releasing Flybots

Linux x64 packages are produced and smoke-tested here. Maintainers explicitly publish releases to the family share and
users choose when to install them. The macOS arm64 ZIP has passed archive and ad hoc signature checks. Launch on a
clean Mac, Developer ID signing and notarization are still pending. There is no Windows build. The iOS device target
has compiled and linked in an unsigned Debug configuration. See [Mobile / iOS](#mobile--ios-qca-workspace).

## Mobile / iOS (QCA workspace)

The shared QCA workspace also ships as a Capacitor iOS app in `ios/App` (native Swift bridge: `FlybotsQcaPlugin`,
`QcaClient`, `KeychainStore`, `SecureTokenView`, `NotificationCoordinator`). The Qoder PAT is entered in a native SwiftUI
sheet, stored in the device Keychain and attached by URLSession to the two official origins only; it never crosses the
Capacitor bridge. The JavaScript side of the bridge is typed-only and tested (`bun test tests/mobile-gateway.test.ts`).

What works here:

- `bun run mobile:build` builds `src/mobile` into `dist/mobile` and syncs it into `ios/App/App/public`. With full Xcode it
  runs `cap sync ios`; on a CommandLineTools-only machine it falls back to `cap copy ios` + `pod install`, which still
  syncs assets, config and native dependencies (`bun run mobile:sync` re-syncs an existing build).
- Deployment target: **iOS/iPadOS 17.0** (`IPHONEOS_DEPLOYMENT_TARGET` in `ios/App/App.xcodeproj/project.pbxproj`,
  iPhone and iPad). Nothing in the native bridge requires iOS 18+.
- APNs host configuration is wired: `App/AppDebug.entitlements` (`aps-environment = development`) and
  `App/AppRelease.entitlements` (`aps-environment = production`) are registered in the Xcode project and set as
  `CODE_SIGN_ENTITLEMENTS` in the matching target configuration, so `registerForRemoteNotifications` has an entitlement
  in both build types. The wiring is regression-tested in `tests/mobile-gateway.test.ts`.
- Attention notifications use the minimal relay (`relay/README.md`). The app reads the relay origin from
  `FlybotsRelayURL` (HTTPS only) in `ios/App/App/Info.plist`; it is empty in this checkout, so a build reports
  notifications as *unavailable* until it is set to a deployed relay.

### Native build and outstanding device checks

- **Unsigned Debug build.** The 2026-12-12 workspace review compiled the Pods and App schemes with the iPhoneOS
  SDK and validated the arm64 app bundle, including the embedded web assets. The build used separate Xcode project
  invocations and a shared products directory. No device or simulator was launched.
- **Signing needs an Apple Developer team** whose App ID (`family.fly.flybots`) has Push Notifications enabled; no team
  or provisioning profile is configured in this checkout.
- **Device APNs end-to-end is unverified**: no signed device build, no deployed relay with an Apple `.p8` provider key,
  so installation registration, webhook endpoint creation/binding, the test delivery and push receipt have not run on a
  real device. The relay itself is covered by `bun run relay:test`.
- The desktop acceptance baseline (`scripts/accept-permissions.ts`) is unrelated to the mobile host and unchanged.

### Mobile A2A (unified Bots, QR/paste import)

A2A agents join the same mobile Bots list as QCA Bots. Import parses the desktop `flybots.a2a.v1` connection shape
(the same one `readConnection` accepts) from a scanned QR (`AVCaptureMetadataOutput`) or the pasteboard; the key and
certificate pin are stored in the Keychain and attached by the native `A2aTransport` (URLSession, per-task pinning
delegate, redirects refused) — neither crosses the Capacitor bridge. The WebView runs the vendored `createA2aBackend`
over a fetch/SSE shim whose requests travel through that native transport. Foreground answers stream; reopening a
conversation reconciles from the peer's durable task. There is no push for A2A (attention alerts stay QCA-only).

Unverified boundaries for mobile A2A:

- **Real-device import acceptance is owner-required and pending**: scanning the desktop *Share over A2A…* QR with the
  phone camera, and pasting the desktop *Copy connection* string into the phone import entry (universal clipboard or
  manual paste), have not been exercised on a device; each must produce a working bot row and a readable card. What is
  verified here is the JavaScript shim/gateway (`bun test tests/a2a-transport.test.ts`), static/guard assertions over
  the Swift sources (`tests/a2a-native.test.ts`), and the protocol chain against a local pinned-TLS peer
  (`tests/a2a-real-acceptance.test.ts`).
- **Trial signing limits**: a Personal Team (free Apple ID) profile expires after 7 days, carries no push entitlement,
  and needs the on-device developer-trust step (a reinstall can reset it). **APNs requires a paid Developer team**
  whose App ID has Push Notifications enabled; with a Personal Team, notifications are unavailable by design.
- **Real-peer acceptance is opt-in**: `FLYBOTS_A2A_URL=<agent url> FLYBOTS_A2A_KEY=<key>
  [FLYBOTS_A2A_PIN=<64 hex>] bun run accept:a2a`. Without the variables it SKIPs (exit 0), never a fabricated pass.
  It has **not been run against a live peer in this checkout** (no env); its assertions are proven against a local
  deterministic A2A peer over self-signed pinned TLS in `tests/a2a-real-acceptance.test.ts`.

## Desktop surfaces (QCA default)

The main window opens on the QCA workspace (`dist/renderer/qca.html`); the complete local VoxLoom app
(`dist/renderer/index.html`) is reached through **Local agents · 本地助手** and returns via **← QCA workspace**. The switch
is a typed IPC call (`flybots:app.page`, payload `{page: "qca"|"local"}`); the main process maps it to its own file and the
renderer never names a URL. Quick ask / *Open in Flybots* / tray targets load the local page before delivering the
conversation. Each page is a distinct IPC surface (`CHANNEL_SURFACES`): the QCA page is served the QCA shell and the page
switch only. Verified here by `bun test` (adoption, shell, IPC), `bun run build` and `bun run smoke:qca-ui` (rendered
desktop/tablet/phone, no clipping, no console errors). The full headless `bun run e2e` drives the local page after the
default-page switch.

Real QCA acceptance is opt-in: `VOXLOOM_QCA_PAT=<token> [VOXLOOM_QCA_REGION=global|cn] bun run accept:qca`. Without a token
it SKIPs (exit 0); it never fabricates a pass. It has **not been run against the live service in this checkout** (no token);
its logic is proven against a captured Forward backend in `tests/qca-real-acceptance.test.ts`. Live behaviour (model
latency, whether a scratch bot surfaces confirmable tools, real 409/SSE timing) remains unverified until a token is supplied.

## Checklist

1. **Version.** Set `version` in `package.json` (the single source: the app, About, the archive name and `build-info.json` all
   read it). Commit on a clean checkout of `main`; `dist/build-info.json` records the commit and whether the tree was dirty.
2. **Vendored SDK.** `bun scripts/sync-agent-client.ts` against the VoxLoom you are releasing with; commit the result. The
   freshness test must pass.
3. **Test.** `bun install --frozen-lockfile`, `bun test`, `bun run typecheck`, `bun run build`, `bun run e2e`,
   `bun run smoke:qca-ui`, `bun run mobile:build`, `bun run relay:test`. Optionally, with a token, `bun run accept:qca`;
   with a live A2A peer, `bun run accept:a2a` (`FLYBOTS_A2A_URL` + `FLYBOTS_A2A_KEY`, optional `FLYBOTS_A2A_PIN`).
4. **Build the VoxLoom binary** with VoxLoom's own script on a clean VoxLoom checkout, for the target platform, **with A2A**
   (a compile-time feature its default build leaves out; without it the app's *Share…* cannot work):
   `cd ../voxloom && VOXLOOM_FEATURES=a2a,group-memory-basic,outcome-memory,personal-memory bun run compile`
   (`dist/voxloom-a2a+group-memory-basic+outcome-memory+personal-memory`; the script puts a non-default feature set in the
   file name, and a `<target>` before it when cross-compiling). Do not substitute an ad-hoc
   `bun build --compile`: the binary must be stamped as compiled by that script. Linux x64 release binaries are built in the
   family's older-glibc container, as for the other desktop package. Use the Bun version in VoxLoom's `packageManager` field.
   The script refuses generated Console / Workbench bundles that differ from what this machine's Bun and its `../aerie`
   checkout would build. Compile with the checkout's own `bun install --frozen-lockfile`: a shared `node_modules` is refused.
   **Agent memory lives in that binary.** Flybots has no memory of its own: the Agent's long-term memory, and the `memory_search`,
   `memory_get` and `memory_note` operations the Agent calls in every run (quick ask included), are the bundled VoxLoom's. A change to
   memory behaviour reaches users only when the binary is rebuilt from a VoxLoom that contains it, with the bundle feature set
   (`BUNDLE_COMPILE_COMMAND` in `scripts/lib/package-lib.ts`, which includes `personal-memory`), and the app is re-packaged and
   re-installed. Before packaging, check the app's own run path against the sibling's working tree (scripted model, nothing real):
   `FLYBOTS_VOXLOOM_WORKING_TREE=1 bun test tests/integration-memory.test.ts` (skips without the variable or without `../voxloom`'s
   `src/memory/agent-memory.ts`).
5. **Package** with the binary as input. The default binary must report the clean `flyclaw-runtime` revision pinned by
   `BUNDLED_RUNTIME_REVISION` in `scripts/lib/package-lib.ts`. Check out that revision in `../flyclaw-runtime` and refresh
   VoxLoom's installed Runtime dependency before compiling. An explicit `--voxloom PATH` or `FLYBOTS_VOXLOOM_BINARY` selects
   a custom binary and overrides the Runtime pin.
   - Linux: `bun run package:linux` (takes the binary of step 4 from `../voxloom/dist/` by default; `--voxloom PATH` names another)
   - Steps 4 and 5 in one, from the newest main lines: `bash scripts/build-app.sh` (`--install` on a Mac also replaces the installed app)
   - macOS (on an Apple-silicon Mac, macOS 15): `bun run package:macos` (or `--voxloom <darwin-arm64 voxloom>`)
     Use `bun run package:macos --zip-only` for the signed app and ZIP with SHA-256 when disk image creation is unavailable.
   The script checks `version --json` for `a2a`, `group-memory-basic`, `outcome-memory`, and `personal-memory`.
   Pass `--allow-no-a2a` to bypass the feature check or `--no-voxloom` to omit the binary. It prints the bundled VoxLoom's version and sha256,
   and says loudly when none is bundled.
6. **Verify the checksums.** In the `release/` directory, run `sha256sum -c Flybots-<version>-linux-x64.tar.gz.sha256` with the actual version. Compare the sha256 the script printed
   for the VoxLoom binary with `resources/voxloom/manifest.json` inside the package and with the binary you built.
7. **Smoke.** `bun run smoke:package` (Linux, needs node, xvfb): unpack, install into a temp HOME, start the installed app,
   bundled VoxLoom verified and used, launch at login, `--hidden`, tamper refusal, uninstall. On a real Linux desktop also
   start it from the menu and log out/in once with launch at login on. On macOS: open the `.app` (right-click, Open for an
   ad-hoc signature), check the status line says `VoxLoom (bundled <version>) is running`, the tray, the shortcut, a login item.
8. **Publish Linux x64** using the shared channel below. Include the bundled VoxLoom version in the release notes, or
   state that the package omits it. Distribute macOS archives and their checksums separately.

## Linux shared release channel

After verifying the Linux package, run the publisher from the Flybots checkout on a machine with Python 3, enough
temporary space to unpack the archive and write access to the mounted family share. Building and testing alone
never change the share.

```bash
bun run publish:linux
```

The publisher reads `version` from `package.json`. It expects the corresponding archive and `.sha256` in `release/`.
It verifies the digest, then unpacks the archive locally with the same layout, version and required-file checks as
the client updater. It executes no files from the archive. It places the immutable package and checksum in
`/ppusw/share/flymj_share/flyclaw-family/flybots/`, then replaces `manifest.json` atomically. The stable manifest
uses `flyclaw.ota.v1` and a `linux-x64` artifact with a relative filename, SHA-256 and byte size. A client needs
only read access to that directory. Restrict write access to release maintainers. The manifest and archive share a
trust boundary, and SHA-256 verifies integrity without authenticating the publisher.

Use a new stable `X.Y.Z` for changed package bytes. Publishing the same bytes again is safe. A conflicting rebuild
under the same version or a downgrade is refused. Older versioned archives remain available. A concurrent publish
reports a busy channel. After a killed publisher, verify no other publisher is running before clearing its reported
`.publish-work` directory. The product publishes its own manifest and leaves the family catalog unchanged.

For a staging channel, pass an **existing family root** to `bun run publish:linux --family-root PATH`. Point the
client at the same root using `flybots update --check --family-root PATH`. Both commands also honor
`FLYCLAW_FAMILY_ROOT`. The root is the directory containing `flybots/`.

An older release without update support needs one manual installation from the new archive. Follow the
[Linux install example](../README.md#install-linux) and relaunch from the menu or `~/.local/bin/flybots`.
After that, users can check for updates in **Local agents → Settings → General** or **About Flybots** in the tray,
then confirm **Install and restart**. The terminal commands are `flybots update --check` and `flybots update`.
The latter leaves a running app on its current version until the user quits and reopens it. The installer adds a
version directory and switches the launcher, menu entry and any existing Flybots autostart entry. It does not open,
copy, reinitialize or migrate a desktop profile or VoxLoom database.

## Desktop background updates

Ship the client with `assets/update-public.pem` once before relying on background updates.
For every release, bump the version and generate `flybots.release.v1` metadata from the final local artifacts.
Use `Flybots-<version>-macOS15-arm64.zip` for `darwin-arm64` and the matching distro tarballs for Linux.
The DMG remains available for manual installation. Verify filenames, sizes and SHA-256 against the local build.
Run `bun scripts/sign-release.ts path/to/releases.json` before publishing `/flybots/releases.json`.
Publish artifacts first and preserve JSON property order. The Ed25519 signature covers the compact JSON without `signature`.
Back up the ignored `.release-keys/updates.pem` securely. On a release host set `FLYBOTS_SIGNING_KEY_PATH` to the
protected signing file. Never package or commit the private key. Changing the public key requires a client rollout.

The default HTTP feed requires a valid signature for in-place updates. An unsigned HTTPS feed also works.
Invalid signatures are rejected. Unsigned HTTP feeds, same-version rebuilds, and unsupported installations
retain the manual download option. The macOS app needs a writable parent directory outside mounted images.
Eligible clients download and verify in the background. Deferring keeps the package until exit.
Restart requires confirmation because it interrupts local tasks. The macOS helper restores the old bundle if
replacement or the launch command fails. It cannot detect a later crash after Launch Services accepts the request.

## Not done

- Unattended installation without restart confirmation.
- Code signing and notarization (Developer ID). macOS users must approve an ad-hoc signed app.
- Windows.
- Reproducible builds: the archive contains build times.
