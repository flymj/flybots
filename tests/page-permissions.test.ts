import { describe, expect, test } from "bun:test"
import { pagePermissionGranted } from "../src/shared/page-permissions.ts"

const pages = {
  main: "file:///app/dist/renderer/index.html",
  quick: "file:///app/dist/renderer/quick.html",
  secure: "file:///app/dist/renderer/secure.html",
  qca: "file:///app/dist/renderer/qca.html",
}

const grant = (over: Partial<Parameters<typeof pagePermissionGranted>[0]> = {}) => pagePermissionGranted({
  permission: "clipboard-sanitized-write",
  frameUrl: pages.main,
  pages,
  isMainWindow: true,
  voiceActive: false,
  ...over,
})

describe("page permissions", () => {
  test("the app's own pages may write the clipboard without any selection or voice call", () => {
    for (const frameUrl of [pages.main, pages.quick, pages.secure, pages.qca]) {
      expect(grant({ frameUrl })).toBe(true)
    }
    expect(grant({ frameUrl: pages.qca, isMainWindow: false })).toBe(true)
  })

  test("clipboard reads and every other permission stay refused, and foreign pages get nothing", () => {
    expect(grant({ permission: "clipboard-read" })).toBe(false)
    expect(grant({ permission: "deprecated-sync-clipboard-read" })).toBe(false)
    expect(grant({ permission: "notifications" })).toBe(false)
    expect(grant({ permission: "geolocation" })).toBe(false)
    expect(grant({ frameUrl: "https://evil.example/" })).toBe(false)
    expect(grant({ frameUrl: undefined })).toBe(false)
    expect(grant({ frameUrl: pages.main + ".evil" })).toBe(false)
  })

  test("the microphone keeps its old rule: audio only, main chat window, while a voice call is open", () => {
    const media = { details: { mediaTypes: ["audio"] } }
    expect(grant({ permission: "media", voiceActive: true, ...media })).toBe(true)
    expect(grant({ permission: "media", voiceActive: false, ...media })).toBe(false)
    expect(grant({ permission: "media", voiceActive: true, isMainWindow: false, ...media })).toBe(false)
    expect(grant({ permission: "media", voiceActive: true, frameUrl: pages.qca, ...media })).toBe(false)
    expect(grant({ permission: "media", voiceActive: true, details: { mediaTypes: ["audio", "video"] } })).toBe(false)
    expect(grant({ permission: "media", voiceActive: true, details: { mediaTypes: [] } })).toBe(false)
    expect(grant({ permission: "media", voiceActive: true })).toBe(false)
  })

  test("the synchronous check handler path answers the same way for audio and clipboard writes", () => {
    expect(grant({ permission: "media", voiceActive: true, details: { mediaType: "audio" } })).toBe(true)
    expect(grant({ permission: "media", voiceActive: true, details: { mediaType: "video" } })).toBe(false)
    expect(grant({ permission: "media", voiceActive: false, details: { mediaType: "audio" } })).toBe(false)
    expect(grant({ details: { mediaType: "audio" } })).toBe(true)
  })
})