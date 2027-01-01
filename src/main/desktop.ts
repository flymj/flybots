// What the IPC handlers need from the desktop shell (windows, tray, global shortcut). main.ts implements it with
// Electron; tests pass fakes. Everything is optional-safe: with no shell, the handlers that need one say so.
import type { LaunchAtLoginView, OpenTarget, ReleaseUpdateView, SecureEndedView, ShortcutStatus } from "../shared/model.ts"
import type { AppPage } from "../shared/ipc.ts"

export interface DesktopHooks {
  checkForUpdates?(): Promise<void>
  releaseUpdates?: {
    status(): ReleaseUpdateView
    check(): Promise<ReleaseUpdateView>
    download(): Promise<ReleaseUpdateView>
    openPage(): void
  }
  showPlazaNotice?: import("./pzone-notifications.ts").ShowPlazaNotice
  plazaFiles?: import("./bundles.ts").BundleFiles
  shortcut(): ShortcutStatus
  /** Registers (or, with null, removes) the global shortcut and returns the outcome; a refusal is `state: "failed"`. */
  applyShortcut(accelerator: string | null): ShortcutStatus
  hideQuick(): void
  resizeQuick(height: number): void
  /** Brings the main window forward. */
  showMain(): void
  /** Shows the main window on one of its two pages (the QCA workspace or the local VoxLoom app) and brings it forward. */
  showPage(page: AppPage, section?: "agent-links"): void
  pmLink?(command: import("../../vendor/pm-link/contracts.ts").Command): Promise<import("../../vendor/pm-link/contracts.ts").Snapshot>
  pmHub?: Pick<ReturnType<typeof import("./pm-hub.ts").createFlybotsPmHub>, "command" | "listAsPmContacts" | "chat"> | undefined
  /** Main-only: import the exact clipboard text inspected by the trusted importer. */
  importPmInvitation?(text: string): Promise<import("../../vendor/pm-link/contracts.ts").Snapshot>
  /** The chat window's count of things with new activity (already clamped), shown as a hint on the app icon. */
  setUnreadCount(count: number): void
  fullscreenStatus(): boolean
  exitFullscreen(): void
  /** Shows the main window on this conversation. */
  openInFlybots(target: OpenTarget): void
  /** A native confirmation that the page cannot click: used before the app is pointed at another binary. */
  confirmBinaryChange(path: string, kind?: "voxloom" | "dws"): Promise<boolean>
  a2aSharing?: {
    /** Fixed audience the engine uses to issue and authenticate this invite. */
    origin: string
    /** Automatic mode only. Null while there is no address to advertise. */
    liveOrigin?: () => string | null
    /** Invalidate any in-progress check for unused legacy invite audiences. */
    onIssuing?: () => void
    discovery?: "off" | "offline" | "unavailable" | "active"
    pin: string
    confirm(agent: string): Promise<boolean>
    copy(text: string): Promise<void>
  } | undefined
  /** The same kind of confirmation before the app signs in to a server over ssh and runs its engine there. */
  confirmServerPeerPair?(first: string, second: string): Promise<boolean>
  confirmServer(host: string): Promise<boolean>
  /** Before an engine is left running on another machine for good (`start`), or ended for every computer that uses it (`stop`). */
  confirmMainComputer?(input: { action: "start" | "stop"; host: string }): Promise<boolean>
  /** Before the data on this computer is replaced by a backup, or a backup is removed. */
  confirmBackup?(input: { action: "restore" | "delete"; at: number }): Promise<boolean>
  /** Before other computers can sign in to this one at a public address. */
  confirmAccountServer?(input: { origin: string }): Promise<boolean>
  /** Before the Agent on the main computer may run commands and use files on this one. */
  confirmComputerAccess?(input: { host: string }): Promise<boolean>
  /** Before Agents may operate the apps and the browser of this computer. */
  confirmDesktopTools?(): Promise<boolean>
  /** The native confirmation before a group is taken over by a machine while its home cannot be reached: it can lose posts the old home had logged and not replicated. */
  confirmTakeover?(input: { group: string; machine: string; cost: string }): Promise<boolean>
  /** The native confirmation before the entries of an Agent's memory that came from a group are removed with "Forget what it learnt here": irreversible, and the page cannot click it. */
  confirmForget?(input: { agent: string; group: string }): Promise<boolean>
  /** The native confirmation before an administrator removes a person from a group (it says what removal cannot do); the page cannot click it. */
  confirmRemovePerson?(input: { person: string; group: string; note: string }): Promise<boolean>
  /** The native confirmation before the person ends a contact or withdraws a contact request (C1). */
  confirmRemoveContact?(input: { name: string; state: string }): Promise<boolean>
  /** The native confirmation before something about a team that cannot be undone from here. */
  confirmTeam?(input: { title: string; message: string; detail: string; button: string }): Promise<boolean>
  /** The native confirmation before the person leaves a group. */
  confirmLeaveGroup?(input: { group: string }): Promise<boolean>
  /** The native confirmation before an outside A2A caller may use tools without asking, or gets full access; the page cannot click it. */
  confirmA2aGrant?(input: { full: boolean; message: string; detail: string }): Promise<boolean>
  confirmCloud?(title: string, detail: string, button: string): Promise<boolean>
  /** The secure-input window (design D4): show it (creating it) and have it read its request; close it; tell the chat window how it ended. */
  showSecureInput(): void
  closeSecureInput(): void
  secureEnded(view: SecureEndedView): void
  /** Launch at login as the system reports it now. */
  launchAtLogin(): LaunchAtLoginView
  /** Applies the choice and returns the resulting system state; throws an Error with a message in words when it cannot. */
  setLaunchAtLogin(enabled: boolean): LaunchAtLoginView
}

export const noDesktop: DesktopHooks = {
  shortcut: () => ({ accelerator: "", state: "off" }),
  applyShortcut: () => ({ accelerator: "", state: "off" }),
  hideQuick: () => undefined,
  resizeQuick: () => undefined,
  showMain: () => undefined,
  showPage: () => undefined,
  setUnreadCount: () => undefined,
  fullscreenStatus: () => false,
  exitFullscreen: () => undefined,
  openInFlybots: () => undefined,
  showSecureInput: () => undefined,
  closeSecureInput: () => undefined,
  secureEnded: () => undefined,
  confirmBinaryChange: async () => false,
  confirmServer: async () => false,
  launchAtLogin: () => ({ supported: false, enabled: false, reason: "Launch at login needs the desktop app." }),
  setLaunchAtLogin: () => { throw new Error("Launch at login needs the desktop app.") },
}

/** Electron 45's clipboard is asynchronous. */
export interface ClipboardLike { readText(): Promise<string>; /** Absent without the desktop: an invitation code is copied here, never through the page. */ writeText?(text: string): Promise<void> | void }
