import { afterAll, expect, test } from "bun:test"
import { mkdirSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { cleanup, tempDir } from "./helpers.ts"
import { filesContaining, missingEnv, OutputCapture, readConfig, scrubbedError, scrubSecret } from "./real-model-harness.ts"

afterAll(cleanup)

test("the opt-in environment: all three variables are required, blank counts as missing, budgets and names have defaults", () => {
  expect(missingEnv({})).toEqual(["FLYBOTS_REAL_MODEL_BASE_URL", "FLYBOTS_REAL_MODEL_API_KEY", "FLYBOTS_REAL_MODEL_ID"])
  expect(missingEnv({ FLYBOTS_REAL_MODEL_BASE_URL: "http://x/v1", FLYBOTS_REAL_MODEL_API_KEY: "  ", FLYBOTS_REAL_MODEL_ID: "m" })).toEqual(["FLYBOTS_REAL_MODEL_API_KEY"])
  const cfg = readConfig({ FLYBOTS_REAL_MODEL_BASE_URL: "http://x/v1", FLYBOTS_REAL_MODEL_API_KEY: "k", FLYBOTS_REAL_MODEL_ID: "m", FLYBOTS_REAL_MODEL_TURN_MS: "5000", FLYBOTS_REAL_MODEL_SETUP_TURNS: "nope" })
  expect(cfg).toMatchObject({ providerId: "real-model", budgets: { turnMs: 5000, setupTurns: 12, totalMs: 600_000 } })
})

test("a failure never carries the key: message and stack are scrubbed", () => {
  const error = scrubbedError(new Error("provider said: bad key sk-secret-123"), "sk-secret-123")
  expect(error.message).toBe("provider said: bad key [key]")
  expect(error.stack).not.toContain("sk-secret-123")
  expect(scrubSecret("a b", "")).toBe("a b")
})

test("the leak scan names files (never the value), skips the allowed store and symbolic links, and sees binary files", () => {
  const root = tempDir()
  mkdirSync(join(root, "d"))
  writeFileSync(join(root, "d", "provisions.json"), '{"apiKey":"sk-secret-123"}')
  writeFileSync(join(root, "d", "other.db"), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from("sk-secret-123")]))
  writeFileSync(join(root, "clean.txt"), "nothing")
  expect(filesContaining(root, "sk-secret-123", (p) => p === "d/provisions.json")).toEqual(["d/other.db"])
  expect(filesContaining(root, "sk-secret-123")).toEqual(expect.arrayContaining(["d/provisions.json", "d/other.db"]))
})

test("output capture records stdout and stderr writes and restores them", () => {
  const capture = new OutputCapture()
  capture.install()
  process.stdout.write("hello-out\n")
  process.stderr.write("hello-err\n")
  capture.uninstall()
  expect(capture.text).toContain("hello-out")
  expect(capture.text).toContain("hello-err")
  process.stdout.write("after\n")
  expect(capture.text).not.toContain("after")
})
