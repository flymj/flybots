// Files and images in groups and in ordinary conversations (design 2026-11-25-group-chat.md section 5, phase G4). Free of Node and DOM APIs:
// it is bundled into the preload script and the renderer.
//
// What crosses to the page: an opaque handle, a name, a size, a kind, a type in words, and a handle for a preview. Never a path, a
// hash, bytes, an origin or a token. The page may DISPLAY an attachment's pixels through `flybots-blob://<handle>` (served by the main
// process, read-only, images only); it cannot read them back and cannot ask for anything else.

/** The URL scheme of the read-only image protocol. The chat window's CSP names it in `img-src` and nowhere else. */
export const BLOB_SCHEME = "flybots-blob"
/** An opaque handle: 22 to 64 URL-safe characters, minted by the main process for ONE window and revoked when it closes. */
export const ATTACHMENT_HANDLE = /^[A-Za-z0-9_-]{22,64}$/u
export const blobUrl = (handle: string): string => `${BLOB_SCHEME}://${handle}`

export const ATTACH_LIMITS = {
  /** Staged files per composer, and attachments per message (the engine's own limit). */
  staged: 10,
  perMessage: 10,
  /** What a pasted image may hold in memory: one image, and all pasted images of a window together. */
  pastedBytes: 32 * 1024 * 1024,
  pastedTotal: 96 * 1024 * 1024,
  /** The largest file any group can allow (the engine's bound); a bigger file is refused when it is chosen. */
  hardMaxBytes: 100 * 1024 * 1024,
  /** A staged file waits this long for the message to be sent. */
  stagedTtlMs: 2 * 60 * 60 * 1000,
  /** The inline thumbnail the engine takes: a WebP of at most 48 KiB and 1,024 pixels a side. */
  thumbBytes: 48 * 1024,
  thumbSide: 1024,
  /** The preview shown on a staged chip. */
  previewSide: 256,
  previewBytes: 32 * 1024,
  /** Ordinary runs: images at most 8, 8 MiB each, 20 MiB in all (the Agent API's own bounds). */
  runImages: 8,
  runImageBytes: 8 * 1024 * 1024,
  runImagesTotal: 20 * 1024 * 1024,
  /** The largest image the page may be shown through the protocol; a larger one is a chip with Save as. */
  viewBytes: 40 * 1024 * 1024,
  /** Files one "Save all" packs into a ZIP (a run lists at most this many), and their bytes together. */
  saveAll: 64,
  saveAllBytes: 1024 * 1024 * 1024,
  /** The same for the files of an A2A peer, which are packed in memory. */
  saveAllPeerBytes: 256 * 1024 * 1024,
  name: 255,
} as const

/** Where a staged file will go: one group's composer, or one ordinary conversation's. */
export const ATTACH_SCOPE = /^(?:group:[A-Za-z0-9_-]{26}|run:[A-Za-z0-9._:-]{8,128})$/u
export type AttachScope = string

export type AttachKind = "image" | "file"
export const IMAGE_TYPES: readonly string[] = ["image/png", "image/jpeg", "image/webp", "image/gif"]

/** A file waiting in a composer, as the page sees it. */
export interface StagedView {
  handle: string
  name: string
  size: number
  kind: AttachKind
  /** The type in words ("PNG image", "PDF document"). */
  typeWords: string
  /** A small picture of an image, for the chip (shown through the protocol). */
  previewHandle?: string
  /** "Agents must not learn from this file". */
  private: boolean
}
/** One choose / paste / drop: what was staged, and why anything was not (in words). */
export interface StageResultView { staged: StagedView[]; problems: string[]; cancelled?: true }
/** How far one file's upload is (events to the chat window, coalesced). */
export interface UploadProgressView { handle: string; sent: number; total: number }

/** How many file chips a message shows before "+N more": a few files are all shown, and folding never hides just one. */
export const shownFiles = (count: number): number => (count <= 6 ? count : 5)
/** What the save dialog offers for "Save all". */
export const SAVE_ALL_NAME = "attachments.zip"
export const saveAllTooLarge = (max: number): string => `These files are more than ${formatBytes(max)} together, too much for one ZIP. Save them one at a time.`

/** An attachment of a posted message as the page sees it (the hash stays in the main process). */
export interface GroupAttachmentView {
  handle: string
  /** The inline thumbnail of an image, drawn through the protocol. */
  thumbHandle?: string
  name: string
  mediaType: string
  typeWords: string
  size: number
  kind: AttachKind
  width?: number
  height?: number
  private?: true
}

// ---------------------------------------------------------------- words

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B"
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const units = ["KB", "MB", "GB", "TB"]
  let value = bytes / 1024
  let unit = 0
  while (value >= 1000 && unit < units.length - 1) { value /= 1024; unit += 1 }
  // The engine's limits are binary (25 MiB); they read as "25 MB" like the rest of the app's sizes.
  const text = value >= 100 || Number.isInteger(value) ? String(Math.round(value)) : value.toFixed(1)
  return `${text} ${units[unit]}`
}

const EXTENSION_WORDS: Record<string, string> = {
  pdf: "PDF document", zip: "ZIP archive", gz: "compressed archive", tgz: "compressed archive", tar: "archive", "7z": "7-Zip archive", rar: "RAR archive",
  txt: "text file", md: "Markdown text", csv: "CSV table", json: "JSON file", xml: "XML file", html: "HTML file", htm: "HTML file", svg: "SVG drawing", log: "log file",
  doc: "Word document", docx: "Word document", xls: "Excel sheet", xlsx: "Excel sheet", ppt: "PowerPoint deck", pptx: "PowerPoint deck",
  mp3: "audio file", wav: "audio file", flac: "audio file", m4a: "audio file", mp4: "video", mov: "video", mkv: "video", webm: "video",
  py: "Python script", js: "JavaScript file", ts: "TypeScript file", sh: "shell script", rs: "Rust file", go: "Go file", java: "Java file",
  exe: "Windows program", msi: "Windows installer", dmg: "macOS disk image", pkg: "macOS installer", app: "macOS app", deb: "Debian package", rpm: "RPM package", appimage: "Linux app", jar: "Java program",
}

const extensionOf = (name: string): string => { const dot = name.lastIndexOf("."); return dot <= 0 || dot === name.length - 1 ? "" : name.slice(dot + 1).toLowerCase() }

/** The type of a file in words: from the type the engine read (never from the name alone), with the name's extension only to say more about plain bytes. */
export function typeWords(mediaType: string, name: string): string {
  switch (mediaType) {
    case "image/png": return "PNG image"
    case "image/jpeg": return "JPEG image"
    case "image/webp": return "WebP image"
    case "image/gif": return "GIF image"
    case "application/pdf": return "PDF document"
    case "application/zip": return "ZIP archive"
    default: break
  }
  const known = EXTENSION_WORDS[extensionOf(name)]
  if (mediaType === "text/plain") return known ?? "text file"
  if (known !== undefined) return known
  const ext = extensionOf(name)
  return ext === "" || ext.length > 8 ? "file" : `${ext.toUpperCase()} file`
}

const RISKY_EXTENSIONS = new Set(["exe", "msi", "bat", "cmd", "com", "scr", "pif", "ps1", "psm1", "vbs", "vbe", "js", "jse", "wsf", "wsh", "hta", "lnk", "reg", "cpl", "jar", "sh", "bash", "zsh", "command", "app", "dmg", "pkg", "run", "appimage", "desktop", "deb", "rpm", "apk", "dll", "so", "dylib", "py", "rb", "pl", "php", "svg", "html", "htm", "xhtml", "url", "workflow", "terminal"])
/** The leading bytes of a program or a script. */
export function looksExecutable(head: Uint8Array): boolean {
  const at = (index: number): number => head[index] ?? -1
  if (at(0) === 0x4d && at(1) === 0x5a) return true // MZ: Windows
  if (at(0) === 0x7f && at(1) === 0x45 && at(2) === 0x4c && at(3) === 0x46) return true // ELF
  if (at(0) === 0x23 && at(1) === 0x21) return true // #! script
  const magic = ((at(0) << 24) | (at(1) << 16) | (at(2) << 8) | at(3)) >>> 0
  return magic === 0xfeedface || magic === 0xfeedfacf || magic === 0xcefaedfe || magic === 0xcffaedfe || magic === 0xcafebabe // Mach-O, Java class / universal
}
/** True when the name or the first bytes say the file can run or script something when opened. */
export function isRisky(name: string, head?: Uint8Array): boolean {
  return RISKY_EXTENSIONS.has(extensionOf(name)) || (head !== undefined && looksExecutable(head))
}

/** What the native confirmation before "Open" says. A program or script gets the stronger warning. */
export function openConfirmation(input: { name: string; size: number; typeWords: string; risky: boolean; sender?: string }): { title: string; message: string; detail: string; button: string } {
  const what = `${input.name} (${input.typeWords}, ${formatBytes(input.size)})`
  if (input.risky) {
    return {
      title: "Open a file that can run code", message: `Open “${input.name}”?`, button: "Open anyway",
      detail: `${what}\n\nThis kind of file can run programs or scripts on your computer when it is opened, with your rights. It came from a chat${input.sender === undefined ? "" : ` (${input.sender})`}. Open it only if you know who sent it and what it does. “Save as…” keeps it without running it.`,
    }
  }
  return {
    title: "Open a file from a chat", message: `Open “${input.name}” with the app your system uses for it?`, button: "Open",
    detail: `${what}\n\nFlybots saves a copy in a temporary folder and hands it to your system's default app. Open files only from people you trust.`,
  }
}

// ---------------------------------------------------------------- refusals in words

export const fileTooLargeText = (size: number, max: number): string => `This file is ${formatBytes(size)}; this group allows ${formatBytes(max)} per file. Send a smaller file, or ask a group admin to raise the limit in Members, Files.`
export const quotaText = (size: number, used: number, quota: number): string => `This group holds ${formatBytes(used)} of ${formatBytes(quota)} of files; adding ${formatBytes(size)} would go over. Remove some files, or ask a group admin to raise the limit in Members, Files.`
export const NO_GROUP_FILES = "This engine cannot take files in groups yet. Update VoxLoom (`voxloom update`) to attach files."
export const NO_RUN_IMAGES = "This engine cannot take images in a conversation yet. Update VoxLoom (`voxloom update`) to attach images."
export const NO_VISION = "This Agent's model cannot see images. Pick a model with vision, or send text."
export const STAGED_GONE = "A file you attached is no longer waiting here (it was removed, or it waited too long). Attach it again."
export const EMPTY_FILE = "That file is empty, so there is nothing to send."
export const NOT_A_FILE = "That is not a file Flybots can send (a folder, or something that is not a regular file)."
export const NO_CLIPBOARD_IMAGE = "The clipboard holds no image. Copy a picture, then paste again."
export const GONE_BLOB = "That file is no longer available: it was removed, or the group no longer holds it."
export const IMAGES_ONLY_NOTE = "Flybots keeps the pictures you attach for this session only; after a reload the history shows “[image: name]”, because the engine does not return them."
export const REMOVAL_NOTE = "Removed from the group on this computer and the group's home. Other people's computers delete their copy when they next sync; a copy someone already saved stays with them."
export const STRIP_REFUSED = (name: string): string => `Could not remove location and camera data from ${name}. Send it as it is by turning off “Remove location and camera data from images” in Settings, or choose another picture.`

export interface RefusalSource { code?: string | undefined; message?: string | undefined; toolCode?: string | undefined; details?: Record<string, unknown> | undefined }
const num = (value: unknown): number | null => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null)

/** A refusal of the engine about a file, in words with its numbers; null when it is not one this app knows (the caller keeps the engine's own sentence). */
export function refusalText(error: RefusalSource): string | null {
  const code = error.toolCode ?? error.code
  const details = error.details ?? {}
  switch (code) {
    case "file_too_large": { const size = num(details.size), max = num(details.maxFileBytes); return size !== null && max !== null ? fileTooLargeText(size, max) : "This file is larger than this group allows. Send a smaller file, or ask a group admin to raise the limit." }
    case "group_quota_exceeded": { const size = num(details.size), used = num(details.usedBytes), quota = num(details.quotaBytes); return size !== null && used !== null && quota !== null ? quotaText(size, used, quota) : "This group has no room for more files. Remove some, or ask a group admin to raise the limit." }
    case "chunk_too_large": return "The file could not be sent in the pieces this engine accepts. Update Flybots and try again."
    case "hash_mismatch": return "The file changed while it was being sent, so the engine refused it. Try sending it again."
    case "thumb_invalid": case "thumb_too_large": return "The engine refused the preview picture of an image. Try again; if it keeps failing, send the image as a file."
    case "blob_missing": return "The engine does not hold a file of this message (it was not uploaded). Try sending again."
    case "model_no_vision": return NO_VISION
    case "blob_removed": return "That file was removed from the group."
    case "blob_expired": return "That file expired: the group keeps files for a limited time (Members, Files)."
    case "blob_unavailable": return "That file is no longer held by the group's home, so it cannot be fetched."
    case "invalid_files": return "These file limits are outside what an engine accepts: a file between 64 KB and 100 MB, the group between 1 MB and 10 GB."
    default: return null
  }
}

// ---------------------------------------------------------------- files settings of a group

export const FILE_RETENTIONS = ["forever", "90d", "30d"] as const
export type FileRetention = (typeof FILE_RETENTIONS)[number]
export const RETENTION_WORDS: Record<FileRetention, string> = { forever: "Keep files for as long as the group exists", "90d": "Delete files after 90 days", "30d": "Delete files after 30 days" }
export const FILE_BOUNDS = { maxFileMin: 64 * 1024, maxFileMax: 100 * 1024 * 1024, quotaMin: 1024 * 1024, quotaMax: 10 * 1024 * 1024 * 1024 } as const

export interface GroupFilesView {
  supported: boolean
  maxFileBytes: number
  quotaBytes: number
  retention: FileRetention
  usedBytes: number
  blobs: number
}
/** `groups.update` may change these (admin only; the engine decides). */
export interface GroupFilesPatch { maxFileBytes?: number; quotaBytes?: number; retention?: FileRetention }

// ---------------------------------------------------------------- the waiting dock's share approval

/** The approval an Agent's `group_share` parks its turn on (`serverId voxloom-group`, `tool share_file`). */
export const isShareApproval = (server: string, tool: string): boolean => server === "voxloom-group" && tool === "share_file"
/**
 * "<Agent> wants to share notes.txt (12 KB) from its files with this group": read from the engine's own summary of the approval (it names the
 * file, its type and size in bytes, and the group); null when the summary is not one this app knows (the generic approval line is shown).
 */
export function shareApprovalText(agent: string, summary: string): { headline: string; group: string | null } | null {
  const m = /^把文件「(.{1,255}?)」（[^，）]{0,100}，(\d{1,15}) 字节）发到群「(.{0,200}?)」/u.exec(summary.trim())
  if (m === null) return null
  const who = agent === "" ? "The Agent" : agent
  return { headline: `${who} wants to share ${m[1]} (${formatBytes(Number(m[2]))}) from its files with this group.`, group: m[3] === "" ? null : m[3]! }
}

/** The view of an engine without group files: nothing is offered. */
export const NO_FILES_VIEW: GroupFilesView = { supported: false, maxFileBytes: 25 * 1024 * 1024, quotaBytes: 1024 * 1024 * 1024, retention: "forever", usedBytes: 0, blobs: 0 }
