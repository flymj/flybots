import { expect, test } from "bun:test"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import * as sdk from "../vendor/voxloom-agent-client/src/index.ts"
import { isGitCheckout, siblingFiles, vendoredDifferences } from "../scripts/sync-agent-client.ts"

const root = join(import.meta.dir, "..")
const contract = JSON.parse(readFileSync(join(root, "vendor", "voxloom-agent-api.v1.json"), "utf8")) as {
  basePath: string; version: number; revision: number
  errors: Array<{ code: string }>
  runEvents: { kinds: string[] }
  context: { kinds: string[] }
  sse: { eventNames: string[] }
  conversations: { idPattern: string }
  limits: { input: number; reply: number; idempotencyKey: number }
}
const sorted = (values: readonly string[]): string[] => [...values].sort()

test("vendored SDK constants equal the vendored contract", () => {
  expect(sdk.API_BASE_PATH).toBe(contract.basePath)
  expect(sdk.API_MAJOR).toBe(contract.version)
  expect(sdk.API_REVISION).toBe(contract.revision)
  expect(sorted(sdk.ERROR_CODES)).toEqual(contract.errors.map((item) => item.code))
  expect(sorted(sdk.RUN_EVENT_KINDS)).toEqual(contract.runEvents.kinds)
  expect(sorted(sdk.CONTEXT_KINDS)).toEqual(contract.context.kinds)
  expect(sorted(Object.values(sdk.SSE_EVENT_NAMES))).toEqual(contract.sse.eventNames)
  expect(sdk.CONVERSATION_ID_PATTERN.source).toBe(contract.conversations.idPattern)
})

test("the app's input limits do not exceed the contract's", async () => {
  const { LIMITS } = await import("../src/shared/ipc.ts")
  expect<number>(LIMITS.input).toBe(contract.limits.input)
  expect<number>(LIMITS.reply).toBe(contract.limits.reply)
})

test("vendored package is <apiMajor>.<revision>.<patch> of its contract, has no dependencies, and records its provenance", () => {
  const pkg = JSON.parse(readFileSync(join(root, "vendor", "voxloom-agent-client", "package.json"), "utf8"))
  expect(pkg.version.split(".").slice(0, 2).join(".")).toBe(`${contract.version}.${contract.revision}`)
  expect(pkg).toMatchObject({ name: "@voxloom/agent-client", type: "module" })
  expect(pkg.dependencies).toBeUndefined()
  const provenance = readFileSync(join(root, "vendor", "voxloom-agent-client", "PROVENANCE.md"), "utf8")
  expect(provenance).toContain(`SDK version: ${pkg.version}`)
  expect(provenance).toMatch(/source commit: [0-9a-f]{40}/u)
})

const sibling = join(root, "..", "voxloom")
const freshness = existsSync(join(sibling, "sdk", "agent-client")) && isGitCheckout(sibling) ? test : test.skip
freshness("vendored SDK and contract are byte-identical to the sibling VoxLoom checkout's committed version (skipped: no ../voxloom checkout)", () => {
  const differing = vendoredDifferences(siblingFiles(sibling))
  if (differing.length > 0) {
    throw new Error(`VoxLoom's SDK or Agent API contract changed; run: bun scripts/sync-agent-client.ts\n  differing: ${differing.join(", ")}`)
  }
})
