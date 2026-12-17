import { describe, expect, test } from "bun:test"
import { resolve } from "node:path"
import {
  buildPlan,
  classifyTests,
  detectChangedAreas,
  GOLDEN_SUITES,
  parseArgs,
  parseBunTestCounts,
  partitionShards,
} from "../scripts/checkin.ts"

const root = resolve(import.meta.dir, "..")

describe("checkin runner classification and planning", () => {
  test("classifies every tests/*.test.* file into exactly one bucket and keeps golden suites intact", () => {
    const classified = classifyTests(root)
    expect(classified.unit.length).toBeGreaterThan(150)
    expect(classified.browser.length).toBeGreaterThanOrEqual(8)
    expect(classified.swift.length).toBeGreaterThanOrEqual(4)
    expect(classified.integration.length).toBeGreaterThanOrEqual(15)

    // No duplicates across buckets.
    const all = [...classified.unit, ...classified.browser, ...classified.swift, ...classified.integration]
    expect(new Set(all).size).toBe(all.length)

    // Golden ACP and DWS/permissions suites exist and reside in fast non-heavy unit files.
    for (const file of [...GOLDEN_SUITES.acp, ...GOLDEN_SUITES.permissions, ...GOLDEN_SUITES.invariants]) {
      expect(classified.unit).toContain(file)
    }
  })

  test("parseArgs validates tier, suite, shards, timeout, and rejects invalid flags", () => {
    expect(parseArgs(["--tier", "fast", "--staged"]).tier).toBe("fast")
    expect(parseArgs(["--suite", "acp"]).suite).toBe("acp")
    expect(parseArgs(["--suite", "permissions"]).suite).toBe("permissions")
    expect(parseArgs(["--shards", "3", "--timeout", "15000", "--strict", "--all"])).toMatchObject({
      shards: 3, timeoutMs: 15000, strict: true, all: true,
    })
    expect(() => parseArgs(["--tier", "bogus"])).toThrow()
    expect(() => parseArgs(["--suite", "nope"])).toThrow()
    expect(() => parseArgs(["--shards", "99"])).toThrow()
    expect(() => parseArgs(["--unknown"])).toThrow()
  })

  test("detectChangedAreas triggers path-aware heavy suites accurately", () => {
    expect(detectChangedAreas(["src/main/acp.ts"])).toMatchObject({ main: true, acp: true, ui: false, mobile: false })
    expect(detectChangedAreas(["src/renderer/components/ApprovalCard.tsx"])).toMatchObject({ ui: true, permissions: true, mobile: false })
    expect(detectChangedAreas(["ios/App/App/A2aImport.swift"])).toMatchObject({ mobile: true, ui: false, main: false })
    expect(detectChangedAreas(["relay/src/main.ts"])).toMatchObject({ relay: true, ui: false, mobile: false })
  })

  test("buildPlan separates Tier 0 (fast), Tier 1 (path-aware checkin), and Tier 2 (full)", () => {
    const classified = classifyTests(root)
    const env = { hasSiblingVoxloom: true, hasSwift: true, platform: "darwin" as const }

    // Tier 0: fast stays lightweight — no build, no Electron, no Playwright.
    const fastPlan = buildPlan(root, parseArgs(["--tier", "fast"]), classified, detectChangedAreas(["src/main/acp.ts"]), env)
    expect(fastPlan.map(s => s.id)).toEqual(["hygiene", "typecheck", "fast-golden"])

    // Tier 1 on ACP/main change: runs unit shards + build + fast Electron settings + core integration, skips mobile/Swift.
    const acpPlan = buildPlan(root, parseArgs(["--tier", "checkin"]), classified, detectChangedAreas(["src/main/acp.ts"]), env)
    expect(acpPlan.map(s => s.id)).toContain("unit-sharded")
    expect(acpPlan.map(s => s.id)).toContain("build")
    expect(acpPlan.map(s => s.id)).toContain("e2e-settings")
    expect(acpPlan.map(s => s.id)).not.toContain("swift-mobile")

    // Tier 1 on DWS/permission UI change: automatically includes Playwright browser tests + QCA UI smoke + Electron.
    const permPlan = buildPlan(root, parseArgs(["--tier", "checkin"]), classified, detectChangedAreas(["src/renderer/components/ApprovalCard.tsx"]), env)
    expect(permPlan.map(s => s.id)).toContain("browser-ui")
    expect(permPlan.map(s => s.id)).toContain("smoke-qca-ui")
    expect(permPlan.map(s => s.id)).toContain("e2e-settings")

    // Tier 2 (full): runs every bucket and every smoke script.
    const fullPlan = buildPlan(root, parseArgs(["--tier", "full"]), classified, detectChangedAreas([]), env)
    for (const required of ["hygiene", "typecheck", "unit-sharded", "build", "browser-ui", "swift-mobile", "integration-all", "smoke-qca-ui", "e2e-full", "e2e-files"]) {
      expect(fullPlan.map(s => s.id)).toContain(required)
    }
  })

  test("partitionShards balances files across workers and parseBunTestCounts aggregates summaries", () => {
    const shards = partitionShards(["a", "b", "c", "d", "e"], 3)
    expect(shards).toEqual([["a", "d"], ["b", "e"], ["c"]])
    expect(parseBunTestCounts(" 42 pass\n 1 fail\n 3 skip\nRan 46 tests\n")).toEqual({ pass: 42, fail: 1, skip: 3 })
  })
})
