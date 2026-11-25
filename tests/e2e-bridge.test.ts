// The e2e smoke script's bridge check (scripts/e2e-bridge.mts): it accepts the reviewed method names and fails on anything that could expose an origin,
// a token or a key. It also keeps the allowlist honest against the real preload: every name on it exists there, and no other name matches.
import { describe, expect, test } from "bun:test"
import { readFileSync } from "node:fs"
import { ALLOWED_SECRET_WORD_METHODS, SECRET_WORDS, bridgeProblems, describeBridge } from "../scripts/e2e-bridge.mts"

const methods = (...names: string[]) => names.map((name) => ({ name, type: "function" }))

describe("bridge exposure check", () => {
  test("ordinary methods and the allowlisted key-sending method pass", () => {
    expect(bridgeProblems(methods("listGroups", "approve", "rotateProviderKey", "getSettings"))).toEqual([])
  })
  test("a new method with origin, token or key in its name fails until it is reviewed", () => {
    for (const name of ["getOrigin", "serverOrigin", "getToken", "apiKey", "readKey", "tokenFor", "rotateProviderKeys"]) expect(bridgeProblems(methods(name))).toEqual([expect.stringContaining(name)])
    expect(bridgeProblems(methods("ROTATEPROVIDERKEY2"))).toHaveLength(1)
  })
  test("a value, an object, a string or a getter on the bridge fails whatever it is called", () => {
    for (const type of ["string", "object", "number", "boolean", "accessor", "undefined"]) expect(bridgeProblems([{ name: "innocent", type }])).toEqual([expect.stringContaining("not a method")])
  })
  test("describeBridge reports data, getters and methods without reading a getter", () => {
    let read = false
    const bridge = { go() { return 1 }, value: "https://127.0.0.1:1234", get hidden() { read = true; return "token" } }
    expect(describeBridge(bridge)).toEqual([{ name: "go", type: "function" }, { name: "hidden", type: "accessor" }, { name: "value", type: "string" }])
    expect(read).toBe(false)
    expect(bridgeProblems(describeBridge(bridge))).toHaveLength(2)
  })
  test("the allowlist matches the real preload: each name is there, and no other method name there has the words", () => {
    const source = readFileSync(new URL("../src/preload/preload.ts", import.meta.url), "utf8")
    const names = [...source.matchAll(/^ {2}(\w+)[:(]/gmu)].map((match) => match[1]!)
    expect(names.length).toBeGreaterThan(50)
    for (const allowed of Object.keys(ALLOWED_SECRET_WORD_METHODS)) expect(names).toContain(allowed)
    expect(names.filter((name) => SECRET_WORDS.test(name) && !(name in ALLOWED_SECRET_WORD_METHODS))).toEqual([])
    for (const reason of Object.values(ALLOWED_SECRET_WORD_METHODS)) expect(reason.length).toBeGreaterThan(40)
  })
})
