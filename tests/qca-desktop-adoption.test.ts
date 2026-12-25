// Task 6: the desktop adopts the QCA workspace as its default page. The main
// window loads qca.html; the complete VoxLoom app stays reachable as the local
// agents page (index.html) through a typed page switch — never a URL the page
// chooses. The QCA page is its own IPC surface: it gets the QCA shell and the
// page switch, and none of the management channels.
import { describe, expect, test } from "bun:test"
import { appPaths } from "../src/main/paths.ts"
import { CHANNELS, CHANNEL_SURFACES, IpcValidationError, parsers, surfaceOfUrl } from "../src/shared/ipc.ts"

const QCA_CHANNELS = [
  CHANNELS.qcaShellCatalog, CHANNELS.qcaShellCreateBot, CHANNELS.qcaShellSessions, CHANNELS.qcaShellSession,
  CHANNELS.qcaShellHistory, CHANNELS.qcaShellSessionModels, CHANNELS.qcaShellCreateSession, CHANNELS.qcaShellSend, CHANNELS.qcaShellConfirm,
  CHANNELS.qcaShellCancel, CHANNELS.qcaShellAttach, CHANNELS.qcaShellDetach, CHANNELS.qcaShellCredentialState,
  CHANNELS.qcaShellConnect, CHANNELS.qcaShellDisconnect, CHANNELS.qcaShellNotificationState,
  CHANNELS.qcaShellRegisterNotifications, CHANNELS.qcaShellUnregisterNotifications,
] as const

describe("the QCA workspace page", () => {
  test("the built app ships a qca.html page with its own file URL", () => {
    const paths = appPaths("/app")
    expect(paths.qcaIndex).toBe("/app/dist/renderer/qca.html")
    expect(paths.qcaUrl).toBe(`file:///app/dist/renderer/qca.html`)
  })

  test("qca.html is its own surface; the legacy chat page keeps its own; anything else is none", () => {
    const paths = appPaths("/app")
    const pages = { main: paths.rendererUrl, quick: paths.quickUrl, secure: paths.secureUrl, qca: paths.qcaUrl }
    expect(surfaceOfUrl(paths.qcaUrl, pages)).toBe("qca")
    expect(surfaceOfUrl(paths.rendererUrl, pages)).toBe("main")
    expect(surfaceOfUrl(paths.quickUrl, pages)).toBe("quick")
    expect(surfaceOfUrl(paths.secureUrl, pages)).toBe("secure")
    expect(surfaceOfUrl(`${paths.qcaUrl}?x=1`, pages)).toBeNull()
    expect(surfaceOfUrl("file:///tmp/evil.html", pages)).toBeNull()
    expect(surfaceOfUrl(undefined, pages)).toBeNull()
  })

  test("the QCA surface is served the QCA shell and the page switch, and no management channel", () => {
    for (const channel of QCA_CHANNELS) {
      expect(CHANNEL_SURFACES[channel]).toContain("qca")
      expect(CHANNEL_SURFACES[channel]).not.toContain("quick")
      expect(CHANNEL_SURFACES[channel]).not.toContain("secure")
    }
    expect(CHANNEL_SURFACES[CHANNELS.appPage]).toEqual(["main", "qca"])
    // The workspace page never manages bots, settings, Changes, models or secrets.
    for (const channel of [
      CHANNELS.botsAdd, CHANNELS.botsRemove, CHANNELS.settingsUpdate, CHANNELS.changesDecide,
      CHANNELS.modelsAdd, CHANNELS.secureOpen, CHANNELS.secureSubmit, CHANNELS.runsStart,
      CHANNELS.quickLoad, CHANNELS.bundlesExport, CHANNELS.serversAdd, CHANNELS.serversSetHome, CHANNELS.serversStopResident, CHANNELS.computersAccess, CHANNELS.desktopToolsSet, CHANNELS.computersChoose, CHANNELS.computersForget, CHANNELS.accountSignIn, CHANNELS.accountCodeSignIn, CHANNELS.accountCode, CHANNELS.accountCodeState, CHANNELS.accountSignOut, CHANNELS.accountMergePlan, CHANNELS.accountMerge, CHANNELS.backups, CHANNELS.backupsRestore, CHANNELS.backupsDelete, CHANNELS.accountHost, CHANNELS.accountHostOpen, CHANNELS.accountHostClose, CHANNELS.accountHostPassword, CHANNELS.agentsCreate,
    ]) {
      expect(CHANNEL_SURFACES[channel]).not.toContain("qca")
    }
  })
})

describe("the typed page switch", () => {
  test("accepts exactly the two pages of the main window", () => {
    expect(parsers[CHANNELS.appPage]({ page: "qca" })).toEqual({ page: "qca" })
    expect(parsers[CHANNELS.appPage]({ page: "local" })).toEqual({ page: "local" })
  })

  test("refuses anything that is not one of the two pages, or smuggles extra fields", () => {
    for (const bad of [undefined, null, {}, { page: "index" }, { page: "https://evil.test" }, { page: "" }, { page: 5 }]) {
      expect(() => parsers[CHANNELS.appPage](bad)).toThrow(IpcValidationError)
    }
    expect(() => parsers[CHANNELS.appPage]({ page: "local", url: "file:///etc/passwd" })).toThrow(IpcValidationError)
    expect(() => parsers[CHANNELS.appPage]({ page: "qca", path: "/tmp/x.html" })).toThrow(IpcValidationError)
  })
})