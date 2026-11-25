// Files of a group as the page sees them (phase G4): the projection of an attachment, and the step that turns the hash of an attachment into a handle
// of ONE window. Pure but for the handle registry it is given.
//
// The projection (`toRawAttachments`) is whitelist and bounds: a hash is 64 lowercase hex characters, a name one printable line, a type from a short list,
// a thumbnail a real WebP of at most 48 KiB decoded. Anything an engine adds, or a thumbnail that is not what it says, is dropped. The result stays INSIDE
// the main process, on its event as non-enumerable properties: if anything forgets `localizeEvent`, the attachments are lost rather than leaked, because a
// non-enumerable property does not survive a structured clone to the page.
import type { GroupView } from "../../vendor/voxloom-agent-client/src/index.ts"
import { ATTACH_LIMITS, FILE_RETENTIONS, IMAGE_TYPES, typeWords, type FileRetention, type GroupAttachmentView, type GroupFilesView } from "../shared/attachments.ts"
import type { GroupEventView } from "../shared/groups.ts"
import { isWebp } from "./attachment-bytes.ts"
import type { BlobHandles } from "./blob-handles.ts"

export interface RawAttachment {
  sha256: string
  name: string
  mediaType: string
  size: number
  kind: "image" | "file"
  width?: number
  height?: number
  thumb?: Uint8Array
  private?: true
}

const SHA = /^[a-f0-9]{64}$/u
const TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,60}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,60}$/u
const MAX_THUMB_BASE64 = Math.ceil(ATTACH_LIMITS.thumbBytes / 3) * 4 + 4
const dimension = (value: unknown): number | undefined => (typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 100_000 ? value : undefined)

/** A name as one printable line of at most 255 characters. */
function fileName(value: unknown): string {
  // eslint-disable-next-line no-control-regex
  const text = typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/gu, " ").trim() : ""
  return (text === "" ? "file" : text).slice(0, ATTACH_LIMITS.name)
}

export function toRawAttachments(value: unknown): RawAttachment[] {
  if (!Array.isArray(value)) return []
  const out: RawAttachment[] = []
  for (const item of value.slice(0, ATTACH_LIMITS.perMessage)) {
    if (typeof item !== "object" || item === null) continue
    const a = item as Record<string, unknown>
    if (typeof a.sha256 !== "string" || !SHA.test(a.sha256)) continue
    const mediaType = typeof a.mediaType === "string" && TYPE.test(a.mediaType) ? a.mediaType : "application/octet-stream"
    const size = typeof a.size === "number" && Number.isSafeInteger(a.size) && a.size >= 0 ? a.size : 0
    // Only the four picture types are drawn as pictures, whatever the engine called the kind.
    const image = IMAGE_TYPES.includes(mediaType)
    let thumb: Uint8Array | undefined
    if (image && typeof a.thumb === "string" && a.thumb.length > 0 && a.thumb.length <= MAX_THUMB_BASE64 && /^[A-Za-z0-9+/]+={0,2}$/u.test(a.thumb)) {
      const bytes = new Uint8Array(Buffer.from(a.thumb, "base64"))
      if (isWebp(bytes, ATTACH_LIMITS.thumbBytes)) thumb = bytes
    }
    const width = image ? dimension(a.width) : undefined
    const height = image ? dimension(a.height) : undefined
    out.push({ sha256: a.sha256, name: fileName(a.name), mediaType, size, kind: image ? "image" : "file", ...(width === undefined || height === undefined ? {} : { width, height }), ...(thumb === undefined ? {} : { thumb }), ...(a.private === true ? { private: true as const } : {}) })
  }
  return out
}

const hide = <T extends object>(view: T, key: string, value: unknown): T => { Object.defineProperty(view, key, { value, enumerable: false, configurable: true }); return view }
export const rawFilesOf = (view: GroupEventView): RawAttachment[] => ((view as { _files?: RawAttachment[] })._files) ?? []
export const removedShaOf = (view: GroupEventView): string | undefined => (view as { _removedSha?: string })._removedSha
/** Keeps the raw attachments of a posted message with its view, out of the page's reach. */
export const withRawFiles = (view: GroupEventView, files: RawAttachment[]): GroupEventView => (files.length === 0 ? view : hide(view, "_files", files))
export const withRemovedSha = (view: GroupEventView, sha256: string): GroupEventView => hide(view, "_removedSha", sha256)

/** The same event with another seq (a queued post has none yet), keeping what is hidden from the page. */
export function withSeq(view: GroupEventView, seq: number): GroupEventView {
  const copy = { ...view, seq } as GroupEventView
  const files = rawFilesOf(view)
  return files.length === 0 ? copy : withRawFiles(copy, files)
}

/**
 * The event as one window may see it: each attachment gets that window's handle (and a handle for its thumbnail), and a removal names the handle of the
 * attachment it removed when this window holds it. The hash never leaves.
 */
export function localizeEvent(handles: BlobHandles, owner: object, ctx: { botId: string; groupId: string }, event: GroupEventView): GroupEventView {
  if (event.type === "message.posted") {
    const files = rawFilesOf(event)
    if (files.length === 0) return event
    const attachments = files.map((file): GroupAttachmentView => {
      const handle = handles.mintBlob(owner, { botId: ctx.botId, groupId: ctx.groupId, sha256: file.sha256, name: file.name, size: file.size, mediaType: file.mediaType, messageSeq: event.seq })
      const thumbHandle = file.thumb === undefined ? null : handles.mintBytes(owner, `thumb:${ctx.groupId}:${event.seq}:${file.sha256}`, file.thumb)
      return { handle, name: file.name, mediaType: file.mediaType, typeWords: typeWords(file.mediaType, file.name), size: file.size, kind: file.kind, ...(file.width === undefined || file.height === undefined ? {} : { width: file.width, height: file.height }), ...(thumbHandle === null ? {} : { thumbHandle }), ...(file.private === true ? { private: true as const } : {}) }
    })
    const { ...plain } = event
    return { ...plain, attachments }
  }
  if (event.type === "file.removed") {
    const sha = removedShaOf(event)
    if (sha === undefined) return event
    handles.markRemoved(ctx.groupId, sha, event.messageSeq)
    const handle = handles.findBlob(owner, ctx.groupId, event.messageSeq, sha)
    const { ...plain } = event
    return handle === undefined ? plain : { ...plain, handle }
  }
  return event
}

/** The group's file limits and what it holds, from the engine's own `files` and `fileUsage` (absent from an engine without group files). */
export function toGroupFilesView(raw: GroupView): GroupFilesView {
  const files = raw.files
  if (files === undefined || typeof files !== "object" || files === null) return { supported: false, maxFileBytes: 25 * 1024 * 1024, quotaBytes: 1024 * 1024 * 1024, retention: "forever", usedBytes: 0, blobs: 0 }
  const num = (value: unknown, fallback: number): number => (typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : fallback)
  const retention: FileRetention = (FILE_RETENTIONS as readonly unknown[]).includes(files.retention) ? files.retention : "forever"
  return { supported: true, maxFileBytes: num(files.maxFileBytes, 25 * 1024 * 1024), quotaBytes: num(files.quotaBytes, 1024 * 1024 * 1024), retention, usedBytes: num(raw.fileUsage?.usedBytes, 0), blobs: num(raw.fileUsage?.blobs, 0) }
}
