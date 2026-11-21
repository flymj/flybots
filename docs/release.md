# Releasing Flybots

Status: Linux x64 packages are produced and smoke-tested here; the macOS package is **unverified**. There is no auto-update, no
code signing or notarization (macOS packages are signed ad hoc), and no Windows build. Every release is manual.

## Checklist

1. **Version.** Set `version` in `package.json` (the single source: the app, About, the archive name and `build-info.json` all
   read it). Commit on a clean checkout of `main`; `dist/build-info.json` records the commit and whether the tree was dirty.
2. **Vendored SDK.** `bun scripts/sync-agent-client.ts` against the VoxLoom you are releasing with; commit the result. The
   freshness test must pass.
3. **Test.** `bun install --frozen-lockfile`, `bun test`, `bun run typecheck`, `bun run build`, `bun run e2e`.
4. **Build the VoxLoom binary** with VoxLoom's own script on a clean VoxLoom checkout, for the target platform, **with A2A**
   (a compile-time feature its default build leaves out; without it the app's *Share…* cannot work):
   `cd ../voxloom && VOXLOOM_FEATURES=a2a,group-memory-basic,outcome-memory,personal-memory bun run compile`
   (`dist/voxloom-a2a+group-memory-basic+outcome-memory+personal-memory`; the script puts a non-default feature set in the
   file name, and a `<target>` before it when cross-compiling). Do not substitute an ad-hoc
   `bun build --compile`: the binary must be stamped as compiled by that script. Linux x64 release binaries are built in the
   family's older-glibc container, as for the other desktop package. The script refuses generated Console / Workbench bundles that
   differ from what this machine's Bun (and its `../aerie` checkout) would build, and VoxLoom pins no Bun version: build where the
   committed bundles were made, or rebuild them (`bun run console:build`, `workbench-ime:build`, `workbench-client:build`) and commit
   that in VoxLoom first. Compile with the checkout's own `bun install --frozen-lockfile`: a shared `node_modules` is refused.
   **Agent memory lives in that binary.** Flybots has no memory of its own: the Agent's long-term memory, and the `memory_search`,
   `memory_get` and `memory_note` operations the Agent calls in every run (quick ask included), are the bundled VoxLoom's. A change to
   memory behaviour reaches users only when the binary is rebuilt from a VoxLoom that contains it, with the bundle feature set
   (`BUNDLE_COMPILE_COMMAND` in `scripts/lib/package-lib.ts`, which includes `personal-memory`), and the app is re-packaged and
   re-installed. Before packaging, check the app's own run path against the sibling's working tree (scripted model, nothing real):
   `FLYBOTS_VOXLOOM_WORKING_TREE=1 bun test tests/integration-memory.test.ts` (skips without the variable or without `../voxloom`'s
   `src/memory/agent-memory.ts`).
5. **Package** with the binary as input:
   - Linux: `bun run package:linux` (takes the binary of step 4 from `../voxloom/dist/` by default; `--voxloom PATH` names another)
   - macOS (on an Apple-silicon Mac, macOS 15): `bun run package:macos` (or `--voxloom <darwin-arm64 voxloom>`)
   The script asks the binary which features it was compiled with (`version --json`) and refuses one without `a2a`
   (`--allow-no-a2a` packages it anyway; `--no-voxloom` bundles none). It prints the bundled VoxLoom's version and sha256,
   and says loudly when none is bundled.
6. **Verify the checksums.** `sha256sum -c release/Flybots-<version>-linux-x64.tar.gz.sha256`; compare the sha256 the script printed
   for the VoxLoom binary with `resources/voxloom/manifest.json` inside the package and with the binary you built.
7. **Smoke.** `bun run smoke:package` (Linux, needs node, xvfb): unpack, install into a temp HOME, start the installed app,
   bundled VoxLoom verified and used, launch at login, `--hidden`, tamper refusal, uninstall. On a real Linux desktop also
   start it from the menu and log out/in once with launch at login on. On macOS: open the `.app` (right-click, Open for an
   ad-hoc signature), check the status line says `VoxLoom (bundled <version>) is running`, the tray, the shortcut, a login item.
8. **Publish** the archive(s) and their `.sha256` files where the family distributes desktop packages; state in the notes
   whether a VoxLoom is bundled and which version.

## Not done

- Auto-update. A newer package is installed over the old one (`install.sh`).
- Code signing and notarization (Developer ID). macOS users must approve an ad-hoc signed app.
- Windows.
- Reproducible builds: the archive contains build times.
