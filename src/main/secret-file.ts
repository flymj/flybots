// The content of a credential file the user chose in the secure-input window, as the main process accepts it: UTF-8 text of at most
// 64 KiB (Agent API `fileValueMaxBytes`). Nothing here is Electron; the dialog and the bounded read are injected by the service.
import { basename } from "node:path"
import { FILE_VALUE_MAX_BYTES } from "../shared/ipc.ts"

export type SecretFileCheck =
  | { ok: true; content: string; bytes: number }
  | { ok: false; reason: "too_large" | "not_text" }

export const FILE_TOO_LARGE = `This file is larger than ${FILE_VALUE_MAX_BYTES / 1024} KiB. A credential file is small text; nothing was loaded.`
export const FILE_NOT_TEXT = "This file is not text (it is binary or not UTF-8). Only a text credential file can be used here; nothing was loaded."
export const FILE_UNREADABLE = "This file could not be read. Check that it exists and that you may read it; nothing was loaded."
export const FILE_EMPTY = "This file is empty. Nothing was loaded."

/** Decodes the bytes strictly: invalid UTF-8, a NUL, or nothing but whitespace is refused, never repaired. */
export function checkSecretFile(bytes: Uint8Array): SecretFileCheck | { ok: false; reason: "empty" } {
  if (bytes.length > FILE_VALUE_MAX_BYTES) return { ok: false, reason: "too_large" }
  let content: string
  try { content = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes) } catch { return { ok: false, reason: "not_text" } }
  if (content.includes("\0")) return { ok: false, reason: "not_text" }
  if (content.trim() === "") return { ok: false, reason: "empty" }
  return { ok: true, content, bytes: bytes.length }
}

/** The file's own name, one printable line of at most 80 characters (never a directory). */
export function displayFileName(path: string): string {
  const name = basename(path).replace(/[\u0000-\u001f\u007f-\u009f‪-‮⁦-⁩]/gu, " ").trim().slice(0, 80)
  return name === "" ? "file" : name
}
