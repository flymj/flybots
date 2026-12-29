import { describe, expect, test } from "bun:test"
import { openArtifactsEnv, parseSettings } from "../src/main/settings.ts"
import { packagedEngineEnv } from "../src/main/host-env.ts"

describe("openArtifacts setting", () => {
  test("parseSettings keeps a boolean enabled and drops anything else", () => {
    expect(parseSettings(JSON.stringify({ openArtifacts: { enabled: false } })).openArtifacts).toEqual({ enabled: false })
    expect(parseSettings(JSON.stringify({ openArtifacts: { enabled: true } })).openArtifacts).toEqual({ enabled: true })
    expect(parseSettings(JSON.stringify({ openArtifacts: { enabled: "no" } })).openArtifacts).toBeUndefined()
    expect(parseSettings(JSON.stringify({ openArtifacts: false })).openArtifacts).toBeUndefined()
    expect(parseSettings(JSON.stringify({})).openArtifacts).toBeUndefined()
  })

  test("absent setting and env leave the engine default (no variable)", () => {
    expect(openArtifactsEnv({}, {})).toEqual({})
  })

  test("the setting maps to VOXLOOM_OPEN_ARTIFACTS", () => {
    expect(openArtifactsEnv({ openArtifacts: { enabled: false } }, {})).toEqual({ VOXLOOM_OPEN_ARTIFACTS: "0" })
    expect(openArtifactsEnv({ openArtifacts: { enabled: true } }, {})).toEqual({ VOXLOOM_OPEN_ARTIFACTS: "1" })
  })

  test("FLYBOTS_OPEN_ARTIFACTS wins over the setting; other values do not count", () => {
    expect(openArtifactsEnv({ openArtifacts: { enabled: true } }, { FLYBOTS_OPEN_ARTIFACTS: "0" })).toEqual({ VOXLOOM_OPEN_ARTIFACTS: "0" })
    expect(openArtifactsEnv({ openArtifacts: { enabled: false } }, { FLYBOTS_OPEN_ARTIFACTS: " 1 " })).toEqual({ VOXLOOM_OPEN_ARTIFACTS: "1" })
    expect(openArtifactsEnv({ openArtifacts: { enabled: false } }, { FLYBOTS_OPEN_ARTIFACTS: "off" })).toEqual({ VOXLOOM_OPEN_ARTIFACTS: "0" })
    expect(openArtifactsEnv({}, { FLYBOTS_OPEN_ARTIFACTS: "" })).toEqual({})
  })

  test("packagedEngineEnv passes the app's VOXLOOM_OPEN_ARTIFACTS through instead of dropping it as foreign wiring", () => {
    const { env, dropped } = packagedEngineEnv({ VOXLOOM_OPEN_ARTIFACTS: "0", VOXLOOM_DATA_DIR: "/other/install", VOXLOOM_NO_WEB_UI: "1" })
    expect(env.VOXLOOM_OPEN_ARTIFACTS).toBe("0")
    expect(env.VOXLOOM_NO_WEB_UI).toBe("1")
    expect(dropped).toEqual(["VOXLOOM_DATA_DIR"])
  })
})