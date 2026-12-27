import { describe, expect, test } from "bun:test"
import { legacyPmNetwork } from "../src/main/pm-link-policy.ts"

describe("PM link migration preserves network choice", () => {
  test("unset uses the product default; explicit off stays off", () => {
    expect(legacyPmNetwork({}, {})).toBeUndefined()
    expect(legacyPmNetwork({}, { VOXLOOM_P2P_RELAY_URL: "  " })).toEqual({ enabled: false })
    expect(legacyPmNetwork({ p2pRelay: { enabled: false } }, { VOXLOOM_P2P_RELAY_URL: "https://old.example" })).toEqual({ enabled: false })
  })
  test("preserves a custom URL and certificate pin", () => {
    const old = { enabled: true, url: "https://relay.example", certPin: "abc" }
    expect(legacyPmNetwork({ p2pRelay: old }, {})).toEqual(old)
    expect(legacyPmNetwork({}, { VOXLOOM_P2P_RELAY_URL: old.url, VOXLOOM_P2P_RELAY_CERT_PIN: old.certPin })).toEqual(old)
  })
  test("malformed or ambiguous choices do not become the official default", () => {
    expect(legacyPmNetwork({ p2pRelay: { enabled: "yes" } }, {})).toEqual({ enabled: false })
    expect(legacyPmNetwork(null, {})).toEqual({ enabled: false })
    expect(legacyPmNetwork({}, { VOXLOOM_P2P_RELAY_CERT_PIN: "abc" })).toEqual({ enabled: false })
  })
})
