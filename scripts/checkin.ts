// Tiered check-in test runner for Flybots.
// Keeps everyday commits fast while blocking regressions before push, merge, and release.
//
// Tiers:
//   --tier fast     (~10-15s, pre-commit): repo hygiene + full typecheck + core invariants + ACP & DWS/permissions golden suites + changed unit tests.
//   --tier checkin  (~45-90s, pre-push / PR CI): fast + sharded pure JS/TS unit suite + build + path-aware heavy checks (UI Playwright / iOS Swift / Electron E2E).
//   --tier full     (release / post-merge): all 200+ tests (unit + browser + swift + integration) + all Electron & Chromium smoke scripts + mobile build.
//
// Focused suites:
//   --suite acp           ACP transport, multi-turn isolation, crash recovery, runtime switcher & migration tests.
//   --suite permissions   DWS physical gate, MCP write/trusted approvals, standing approvals, DingTalk duties & A2A boundaries.
//   --suite invariants    Core security/IPC/vendor/isolation invariants.
//
// Options:
//   --staged              Inspect staged files (pre-commit).
//   --base <ref>          Diff changed files against <ref> (default: upstream or origin/master / HEAD~1).
//   --all                 Force all path-aware heavy suites in checkin tier.
//   --strict              Fail if a runnable test suite reports unexpected skips (or missing Chromium on UI runs).
//   --shards <1..8>       Parallel worker count for sharded bun test runs (default: min(4, cpuCount)).
//   --timeout <ms>        Per-test timeout passed to bun test (5000..300000).
//   --dry-run             Print the resolved execution plan without running commands.
import { spawnSync } from "node:child_process"
import { closeSync, existsSync, lstatSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync } from "node:fs"
import { availableParallelism, tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"

export type Tier = "fast" | "checkin" | "full"
export type NamedSuite = "acp" | "permissions" | "invariants"
export type TestBucket = "unit" | "browser" | "swift" | "integration"

export interface ClassifiedTests {
  unit: string[]
  browser: string[]
  swift: string[]
  integration: string[]
}

export interface ChangedAreas {
  ui: boolean
  mobile: boolean
  main: boolean
  relay: boolean
  acp: boolean
  permissions: boolean
  changedTests: string[]
}

export interface CheckinArgs {
  tier: Tier
  suite: NamedSuite | null
  staged: boolean
  base: string | null
  all: boolean
  strict: boolean
  shards: number
  timeoutMs: number | null
  dryRun: boolean
}

export interface PlanStep {
  id: string
  label: string
  kind: "hygiene" | "command" | "bun-test" | "bun-test-sharded"
  command?: string[]
  files?: string[]
  shards?: number
  optionalSkipReason?: string
}

export const GOLDEN_SUITES: Record<NamedSuite, readonly string[]> = {
  invariants: [
    "tests/vendor.test.ts",
    "tests/ipc.test.ts",
    "tests/e2e-bridge.test.ts",
    "tests/blob-protocol.test.ts",
    "tests/engine-isolation.test.ts",
    "tests/secure-input.test.ts",
    "tests/qca.test.ts",
    "tests/a2a-shell.test.ts",
    "tests/checkin-runner.test.ts",
  ],
  acp: [
    "tests/checkin-acp-stability.test.ts",
    "tests/acp.test.ts",
    "tests/agent-delete-and-acp-migrate.test.ts",
    "tests/conversation-header-runtime.test.tsx",
  ],
  permissions: [
    "tests/checkin-dws-permissions.test.ts",
    "tests/checkin-dws-permissions-ui.test.tsx",
    "tests/standing-approvals.test.ts",
    "tests/standing-state.test.ts",
    "tests/approval-card-mcp.test.tsx",
    "tests/approval-dock.test.tsx",
    "tests/dingtalk-duties-ipc.test.ts",
    "tests/dingtalk-duty-profiles.test.ts",
    "tests/dingtalk-duty-request.test.ts",
    "tests/a2a-approval-banner.test.tsx",
    "tests/extensions.test.tsx",
    "tests/host-env.test.ts",
    "tests/changes.test.ts",
    "tests/changes-kinds.test.ts",
    "tests/changes-state.test.ts",
  ],
}

export const CORE_INTEGRATION_TESTS: readonly string[] = [
  "tests/integration-voxloom.test.ts",
  "tests/integration-changes.test.ts",
  "tests/integration-models.test.ts",
]

const TEST_FILE_PATTERN = /\.test\.[cm]?[jt]sx?$/u

export function defaultShardCount(): number {
  try { return Math.max(2, Math.min(4, availableParallelism())) } catch { return 4 }
}

export function parseArgs(argv: readonly string[]): CheckinArgs {
  let tier: Tier = "checkin"
  let suite: NamedSuite | null = null
  let staged = false
  let base: string | null = null
  let all = false
  let strict = false
  let shards = defaultShardCount()
  let timeoutMs: number | null = null
  let dryRun = false

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!
    if (arg === "--tier") {
      const val = argv[++i]
      if (val !== "fast" && val !== "checkin" && val !== "full") throw new Error(`Invalid --tier "${val ?? ""}" (expected fast | checkin | full)`)
      tier = val
    } else if (arg === "--suite") {
      const val = argv[++i]
      if (val !== "acp" && val !== "permissions" && val !== "invariants") throw new Error(`Invalid --suite "${val ?? ""}" (expected acp | permissions | invariants)`)
      suite = val
    } else if (arg === "--staged") {
      staged = true
    } else if (arg === "--base") {
      const val = argv[++i]
      if (!val) throw new Error("--base requires a git ref")
      base = val
    } else if (arg === "--all") {
      all = true
    } else if (arg === "--strict") {
      strict = true
    } else if (arg === "--shards") {
      const val = argv[++i]
      if (!val || !/^[1-8]$/u.test(val)) throw new Error("--shards must be an integer between 1 and 8")
      shards = Number(val)
    } else if (arg === "--timeout") {
      const val = argv[++i]
      if (!val || !/^\d+$/u.test(val) || Number(val) < 5_000 || Number(val) > 300_000) throw new Error("--timeout must be between 5000 and 300000 ms")
      timeoutMs = Number(val)
    } else if (arg === "--dry-run") {
      dryRun = true
    } else if (arg === "--help" || arg === "-h") {
      console.log([
        "Usage: bun scripts/checkin.ts [options]",
        "  --tier fast|checkin|full   Check-in gate level (default: checkin)",
        "  --suite acp|permissions|invariants  Run one focused golden suite",
        "  --staged                   Inspect git staged files (for pre-commit)",
        "  --base <ref>               Diff against <ref> for path-aware heavy checks",
        "  --all                      Run all path-aware heavy checks in checkin tier",
        "  --strict                   Fail on unexpected skipped tests in required steps",
        "  --shards <1..8>            Parallel bun test shards (default: auto 2..4)",
        "  --timeout <ms>             Per-test timeout in ms (5000..300000)",
        "  --dry-run                  Print the execution plan without running",
      ].join("\n"))
      process.exit(0)
    } else {
      throw new Error(`Unknown option: ${arg}`)
    }
  }
  return { tier, suite, staged, base, all, strict, shards, timeoutMs, dryRun }
}

/** Dynamically categorizes all test files in `tests/` so newly added tests join the right tier automatically. */
export function classifyTests(root: string): ClassifiedTests {
  const dir = join(root, "tests")
  const names = readdirSync(dir)
    .filter(name => TEST_FILE_PATTERN.test(name))
    .sort()
  const result: ClassifiedTests = { unit: [], browser: [], swift: [], integration: [] }
  for (const name of names) {
    const rel = `tests/${name}`
    if (name.startsWith("integration-")) {
      result.integration.push(rel)
      continue
    }
    const content = readFileSync(join(dir, name), "utf8")
    if (content.includes("playwright-core")) {
      result.browser.push(rel)
    } else if (content.includes("swiftc") || content.includes('"swift"')) {
      result.swift.push(rel)
    } else {
      result.unit.push(rel)
    }
  }
  return result
}

/** Round-robin splits files into N balanced shards so parallel workers finish together. */
export function partitionShards(files: readonly string[], shardCount: number): string[][] {
  const count = Math.max(1, Math.min(shardCount, files.length))
  const shards: string[][] = Array.from({ length: count }, () => [])
  for (let i = 0; i < files.length; i += 1) {
    shards[i % count]!.push(files[i]!)
  }
  return shards.filter(group => group.length > 0)
}

/** Maps changed repo-relative paths to affected subsystems for path-aware Tier 1 checks. */
export function detectChangedAreas(changedFiles: readonly string[]): ChangedAreas {
  const areas: ChangedAreas = {
    ui: false,
    mobile: false,
    main: false,
    relay: false,
    acp: false,
    permissions: false,
    changedTests: [],
  }
  for (const raw of changedFiles) {
    const file = raw.replaceAll("\\", "/")
    if (file === "") continue
    if (file.startsWith("tests/") && TEST_FILE_PATTERN.test(file)) areas.changedTests.push(file)
    if (
      file.startsWith("src/renderer/")
      || file.startsWith("src/qca-ui/")
      || file.startsWith("src/agent-settings/")
      || file.startsWith("src/shared/")
      || file === "scripts/qca-ui-smoke.mts"
      || file === "scripts/smoke-qca-a2a-files.mts"
    ) {
      areas.ui = true
    }
    if (file.startsWith("ios/") || file.startsWith("src/mobile/") || file === "capacitor.config.ts" || file === "scripts/mobile-build.ts") {
      areas.mobile = true
    }
    if (
      file.startsWith("src/main/")
      || file.startsWith("src/preload/")
      || file.startsWith("vendor/")
      || file === "scripts/build.ts"
      || file.startsWith("scripts/e2e-")
      || file === "package.json"
    ) {
      areas.main = true
    }
    if (file.startsWith("relay/")) areas.relay = true
    if (/(?:^|\/).*acp/iu.test(file) || file.includes("ConversationHeader") || file.includes("NewAgentDialog") || file.includes("ModelsPage")) {
      areas.acp = true
    }
    if (/(?:dws|dingtalk|approv|standing|extensions|host-env|sidecar|ipc|changes)/iu.test(file)) {
      areas.permissions = true
    }
  }
  areas.changedTests = [...new Set(areas.changedTests)].sort()
  return areas
}

function gitLines(root: string, args: string[]): string[] {
  const res = spawnSync("git", ["-C", root, ...args], { encoding: "utf8" })
  if (res.status !== 0) return []
  return res.stdout.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
}

export function resolveChangedFiles(root: string, options: { staged: boolean; base: string | null }): string[] {
  if (options.staged) {
    return gitLines(root, ["diff", "--cached", "--name-only", "--diff-filter=ACMR"])
  }
  const candidates = options.base ? [options.base] : ["@{upstream}", "origin/master", "origin/main", "HEAD~1"]
  const files = new Set<string>()
  for (const ref of candidates) {
    const check = spawnSync("git", ["-C", root, "rev-parse", "--verify", "--quiet", ref], { stdio: "ignore" })
    if (check.status === 0) {
      for (const file of gitLines(root, ["diff", "--name-only", "--diff-filter=ACMR", `${ref}...HEAD`])) files.add(file)
      break
    }
  }
  for (const file of gitLines(root, ["diff", "--cached", "--name-only", "--diff-filter=ACMR"])) files.add(file)
  for (const file of gitLines(root, ["diff", "--name-only", "--diff-filter=ACMR"])) files.add(file)
  return [...files].sort()
}

/** Rejects common repo hygiene regressions (e.g. accidentally tracked node_modules symlinks). */
export function checkRepoHygiene(root: string, options: { staged: boolean }): string[] {
  const problems: string[] = []
  const tracked = options.staged
    ? gitLines(root, ["diff", "--cached", "--name-only", "--diff-filter=ACMR"])
    : gitLines(root, ["ls-files"])
  for (const file of tracked) {
    if (file === "node_modules" || file.startsWith("node_modules/") || file.includes("/node_modules/")) {
      problems.push(`Tracked path inside node_modules is forbidden: ${file}`)
      continue
    }
    const full = join(root, file)
    if (existsSync(full)) {
      try {
        if (lstatSync(full).isSymbolicLink() && file.includes("node_modules")) {
          problems.push(`Tracked node_modules symlink is forbidden: ${file}`)
        }
      } catch { /* ignore vanished */ }
    }
  }
  return problems
}

export interface EnvironmentCaps {
  hasSiblingVoxloom: boolean
  hasSwift: boolean
  platform: NodeJS.Platform
}

export function probeEnvironment(root: string): EnvironmentCaps {
  const siblingVoxloom = join(root, "..", "voxloom")
  const hasSiblingVoxloom = existsSync(join(siblingVoxloom, "src", "main.ts")) && existsSync(join(siblingVoxloom, "node_modules"))
  const hasSwift = spawnSync("swiftc", ["--version"], { stdio: "ignore" }).status === 0
  return { hasSiblingVoxloom, hasSwift, platform: process.platform }
}

const existingFiles = (root: string, list: readonly string[]): string[] =>
  [...new Set(list)].filter(rel => existsSync(join(root, rel)))

/** Constructs the deterministic ordered plan for the requested tier/suite. */
export function buildPlan(
  root: string,
  args: CheckinArgs,
  classified: ClassifiedTests,
  areas: ChangedAreas,
  env: EnvironmentCaps,
): PlanStep[] {
  if (args.suite !== null) {
    const files = existingFiles(root, GOLDEN_SUITES[args.suite])
    return [
      { id: "typecheck", label: "Typecheck (node + renderer + e2e + relay)", kind: "command", command: ["bun", "run", "typecheck"] },
      { id: `suite-${args.suite}`, label: `Golden suite: ${args.suite} (${files.length} files)`, kind: "bun-test", files },
    ]
  }

  const steps: PlanStep[] = [
    { id: "hygiene", label: "Repo hygiene check", kind: "hygiene" },
    { id: "typecheck", label: "Typecheck (node + renderer + e2e + relay)", kind: "command", command: ["bun", "run", "typecheck"] },
  ]

  if (args.tier === "fast") {
    const unitSet = new Set(classified.unit)
    const fastFiles = existingFiles(root, [
      ...GOLDEN_SUITES.invariants,
      ...GOLDEN_SUITES.acp,
      ...GOLDEN_SUITES.permissions,
      ...areas.changedTests.filter(file => unitSet.has(file)),
    ])
    steps.push({
      id: "fast-golden",
      label: `Golden invariants + ACP + DWS/permissions + changed unit tests (${fastFiles.length} files)`,
      kind: "bun-test",
      files: fastFiles,
    })
    return steps
  }

  // Tier 1 (checkin) and Tier 2 (full) both run all pure JS/TS unit tests in parallel shards + full desktop/mobile build.
  steps.push({
    id: "unit-sharded",
    label: `Pure JS/TS unit & state tests (${classified.unit.length} files, ${args.shards} shards)`,
    kind: "bun-test-sharded",
    files: classified.unit,
    shards: args.shards,
  })
  steps.push({ id: "build", label: "Build desktop & mobile bundles (dist/)", kind: "command", command: ["bun", "run", "build"] })

  if (args.tier === "checkin") {
    const runUi = args.all || areas.ui || areas.permissions
    const runMobile = args.all || areas.mobile
    const runMain = args.all || areas.main || areas.acp || areas.permissions

    if (runUi && classified.browser.length > 0) {
      steps.push({
        id: "browser-ui",
        label: `Playwright browser component tests (${classified.browser.length} files)`,
        kind: "bun-test-sharded",
        files: classified.browser,
        shards: Math.min(2, args.shards),
      })
      steps.push({ id: "smoke-qca-ui", label: "QCA workspace UI smoke (headless Chromium)", kind: "command", command: ["bun", "run", "smoke:qca-ui"] })
      steps.push({ id: "smoke-qca-a2a-files", label: "QCA A2A attachment UI smoke", kind: "command", command: ["bun", "run", "smoke:qca-a2a-files"] })
    }

    if (runMobile && classified.swift.length > 0) {
      steps.push({
        id: "swift-mobile",
        label: `Mobile / Swift native boundary tests (${classified.swift.length} files)`,
        kind: "bun-test",
        files: classified.swift,
        ...(env.hasSwift ? {} : { optionalSkipReason: "swiftc unavailable on this host" }),
      })
      steps.push({ id: "mobile-bundle", label: "Mobile bundle build (--no-sync)", kind: "command", command: ["bun", "scripts/mobile-build.ts", "--no-sync"] })
    }

    if (runMain) {
      steps.push({
        id: "e2e-settings",
        label: args.all ? "Full Electron E2E smoke" : "Electron fast E2E smoke (--settings)",
        kind: "command",
        command: args.all ? ["node", "scripts/e2e-smoke.mts"] : ["node", "scripts/e2e-smoke.mts", "--settings"],
      })
      const coreIntegration = existingFiles(root, CORE_INTEGRATION_TESTS)
      if (coreIntegration.length > 0) {
        steps.push({
          id: "integration-core",
          label: `Core VoxLoom integration tests (${coreIntegration.length} files)`,
          kind: "bun-test",
          files: coreIntegration,
          ...(env.hasSiblingVoxloom ? {} : { optionalSkipReason: "sibling ../voxloom checkout with node_modules not found" }),
        })
      }
    }
    return steps
  }

  // Tier 2 (full): run every heavy test bucket and every smoke script.
  if (classified.browser.length > 0) {
    steps.push({
      id: "browser-ui",
      label: `Playwright browser component tests (${classified.browser.length} files)`,
      kind: "bun-test-sharded",
      files: classified.browser,
      shards: Math.min(2, args.shards),
    })
  }
  if (classified.swift.length > 0) {
    steps.push({
      id: "swift-mobile",
      label: `Mobile / Swift native boundary tests (${classified.swift.length} files)`,
      kind: "bun-test",
      files: classified.swift,
      ...(env.hasSwift ? {} : { optionalSkipReason: "swiftc unavailable on this host" }),
    })
  }
  if (classified.integration.length > 0) {
    steps.push({
      id: "integration-all",
      label: `All VoxLoom integration tests (${classified.integration.length} files)`,
      kind: "bun-test-sharded",
      files: classified.integration,
      shards: Math.min(2, args.shards),
      ...(env.hasSiblingVoxloom ? {} : { optionalSkipReason: "sibling ../voxloom checkout with node_modules not found" }),
    })
  }
  steps.push({ id: "smoke-qca-ui", label: "QCA workspace UI smoke (headless Chromium)", kind: "command", command: ["bun", "run", "smoke:qca-ui"] })
  steps.push({ id: "smoke-qca-a2a-files", label: "QCA A2A attachment UI smoke", kind: "command", command: ["bun", "run", "smoke:qca-a2a-files"] })
  steps.push({ id: "e2e-full", label: "Full Electron E2E smoke", kind: "command", command: ["bun", "run", "e2e"] })
  steps.push({ id: "e2e-voice", label: "Electron realtime voice E2E", kind: "command", command: ["bun", "run", "e2e:voice"] })
  steps.push({
    id: "e2e-files",
    label: "Electron group files & blob CSP E2E",
    kind: "command",
    command: ["bun", "run", "e2e:files"],
    ...(env.hasSiblingVoxloom ? {} : { optionalSkipReason: "sibling ../voxloom checkout with node_modules not found" }),
  })
  steps.push({
    id: "mobile-build",
    label: env.platform === "darwin" ? "Mobile build + Capacitor iOS sync" : "Mobile bundle build (--no-sync)",
    kind: "command",
    command: env.platform === "darwin" ? ["bun", "run", "mobile:build"] : ["bun", "scripts/mobile-build.ts", "--no-sync"],
  })
  return steps
}

interface BunTestCounts { pass: number; fail: number; skip: number }

export function parseBunTestCounts(output: string): BunTestCounts {
  let pass = 0
  let fail = 0
  let skip = 0
  for (const line of output.split(/\r?\n/u)) {
    const trimmed = line.trim()
    const m = /^(\d+)\s+(pass|fail|skip)\b/u.exec(trimmed)
    if (!m) continue
    const n = Number(m[1])
    if (m[2] === "pass") pass += n
    else if (m[2] === "fail") fail += n
    else if (m[2] === "skip") skip += n
  }
  return { pass, fail, skip }
}

async function runShardedBunTest(
  root: string,
  files: readonly string[],
  shardCount: number,
  timeoutMs: number | null,
  env: Record<string, string | undefined>,
): Promise<{ status: number; counts: BunTestCounts }> {
  const groups = partitionShards(files, shardCount)
  const logDir = mkdtempSync(join(tmpdir(), "flybots-checkin-"))
  const bunBin = process.execPath
  const extra = timeoutMs === null ? [] : ["--timeout", String(timeoutMs)]
  try {
    const results = await Promise.all(groups.map(async (group, idx) => {
      const logPath = join(logDir, `shard-${idx + 1}.log`)
      const fd = openSync(logPath, "wx", 0o600)
      let child: ReturnType<typeof Bun.spawn>
      try {
        child = Bun.spawn([bunBin, "test", ...extra, ...group], { cwd: root, env, stdout: fd, stderr: fd })
      } finally {
        closeSync(fd)
      }
      const status = await child.exited
      const text = readFileSync(logPath, "utf8")
      const counts = parseBunTestCounts(text)
      const tag = status === 0 ? "PASS" : "FAIL"
      console.log(`  [shard ${idx + 1}/${groups.length}] ${tag} (${group.length} files: ${counts.pass} pass, ${counts.fail} fail, ${counts.skip} skip)`)
      if (status !== 0) {
        // Print failing lines directly so developers see the root cause without hunting temp logs.
        const lines = text.split(/\r?\n/u)
        const excerpt = lines.slice(-60).join("\n")
        console.error(excerpt)
      }
      return { status, counts }
    }))
    const total: BunTestCounts = { pass: 0, fail: 0, skip: 0 }
    let exitCode = 0
    for (const r of results) {
      total.pass += r.counts.pass
      total.fail += r.counts.fail
      total.skip += r.counts.skip
      if (r.status !== 0) exitCode = 1
    }
    return { status: exitCode, counts: total }
  } finally {
    rmSync(logDir, { recursive: true, force: true })
  }
}

async function runSingleCommand(
  root: string,
  command: readonly string[],
  env: Record<string, string | undefined>,
  capture = false,
): Promise<{ status: number; output: string }> {
  const exe = command[0] === "bun" ? process.execPath : command[0]!
  const child = Bun.spawn([exe, ...command.slice(1)], {
    cwd: root,
    env,
    stdout: capture ? "pipe" : "inherit",
    stderr: capture ? "pipe" : "inherit",
  })
  if (!capture) {
    return { status: await child.exited, output: "" }
  }
  const [status, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout as ReadableStream).text(),
    new Response(child.stderr as ReadableStream).text(),
  ])
  const output = `${stdout}${stderr}`
  if (status !== 0) process.stderr.write(output)
  return { status, output }
}

export async function runCheckin(argv: readonly string[] = process.argv.slice(2), root = resolve(import.meta.dir, "..")): Promise<number> {
  const args = parseArgs(argv)
  const classified = classifyTests(root)
  const changed = resolveChangedFiles(root, { staged: args.staged, base: args.base })
  const areas = detectChangedAreas(changed)
  const caps = probeEnvironment(root)
  const steps = buildPlan(root, args, classified, areas, caps)

  const header = args.suite !== null ? `suite=${args.suite}` : `tier=${args.tier}${args.all ? " --all" : ""}`
  console.log(`Flybots check-in (${header}, shards=${args.shards}, changed=${changed.length} files)`)
  if (args.tier === "checkin" && args.suite === null && !args.all) {
    const active = (["ui", "mobile", "main", "relay", "acp", "permissions"] as const).filter(k => areas[k])
    console.log(`  Detected areas: ${active.length === 0 ? "none (unit + build baseline)" : active.join(", ")}`)
  }

  if (args.dryRun) {
    for (const step of steps) {
      const note = step.optionalSkipReason ? ` [SKIP: ${step.optionalSkipReason}]` : ""
      console.log(`  - ${step.id}: ${step.label}${note}`)
    }
    return 0
  }

  const execDir = dirname(process.execPath)
  const childEnv: Record<string, string | undefined> = {
    ...process.env,
    PATH: `${execDir}:${process.env.PATH ?? ""}`,
  }
  // Hooks need the caller's index for change detection. Tests create their own repositories.
  for (const name of Bun.spawnSync(["git", "rev-parse", "--local-env-vars"], { cwd: root }).stdout.toString().trim().split("\n")) {
    delete childEnv[name]
  }
  const startedAll = Date.now()
  let totalPass = 0
  let totalSkip = 0
  let skippedSteps = 0

  for (const step of steps) {
    const t0 = Date.now()
    if (step.optionalSkipReason !== undefined) {
      skippedSteps += 1
      console.log(`SKIP [${step.id}] ${step.label} — ${step.optionalSkipReason}`)
      continue
    }
    console.log(`\n==> [${step.id}] ${step.label}`)

    if (step.kind === "hygiene") {
      const problems = checkRepoHygiene(root, { staged: args.staged })
      if (problems.length > 0) {
        for (const p of problems) console.error(`  FAIL: ${p}`)
        return 1
      }
      console.log(`PASS [${step.id}] (${((Date.now() - t0) / 1000).toFixed(1)}s)`)
      continue
    }

    if (step.kind === "command") {
      const { status } = await runSingleCommand(root, step.command!, childEnv, false)
      if (status !== 0) {
        console.error(`FAIL [${step.id}] exit=${status} (${((Date.now() - t0) / 1000).toFixed(1)}s)`)
        return status
      }
      console.log(`PASS [${step.id}] (${((Date.now() - t0) / 1000).toFixed(1)}s)`)
      continue
    }

    if (step.kind === "bun-test") {
      const files = step.files ?? []
      if (files.length === 0) continue
      const cmd = ["bun", "test", ...(args.timeoutMs === null ? [] : ["--timeout", String(args.timeoutMs)]), ...files]
      const { status, output } = await runSingleCommand(root, cmd, childEnv, true)
      const counts = parseBunTestCounts(output)
      totalPass += counts.pass
      totalSkip += counts.skip
      if (status !== 0) {
        console.error(`FAIL [${step.id}] (${counts.pass} pass, ${counts.fail} fail, ${counts.skip} skip; ${((Date.now() - t0) / 1000).toFixed(1)}s)`)
        return status
      }
      console.log(`PASS [${step.id}] (${counts.pass} pass, ${counts.skip} skip; ${((Date.now() - t0) / 1000).toFixed(1)}s)`)
      continue
    }

    if (step.kind === "bun-test-sharded") {
      const files = step.files ?? []
      if (files.length === 0) continue
      const { status, counts } = await runShardedBunTest(root, files, step.shards ?? args.shards, args.timeoutMs, childEnv)
      totalPass += counts.pass
      totalSkip += counts.skip
      if (status !== 0) {
        console.error(`FAIL [${step.id}] (${counts.pass} pass, ${counts.fail} fail, ${counts.skip} skip; ${((Date.now() - t0) / 1000).toFixed(1)}s)`)
        return status
      }
      console.log(`PASS [${step.id}] (${counts.pass} pass, ${counts.skip} skip; ${((Date.now() - t0) / 1000).toFixed(1)}s)`)
    }
  }

  const elapsed = ((Date.now() - startedAll) / 1000).toFixed(1)
  console.log(`\nCheck-in PASSED (${header}) in ${elapsed}s — ${totalPass} tests passed, ${totalSkip} skipped, ${skippedSteps} optional steps skipped.`)
  if (args.strict && skippedSteps > 0) {
    console.error(`STRICT MODE FAILED: ${skippedSteps} optional step(s) were skipped.`)
    return 1
  }
  return 0
}

if (import.meta.main) {
  try {
    process.exitCode = await runCheckin()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}
