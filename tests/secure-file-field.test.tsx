// The secure-input window's file field: the reducer (what the page holds), the project of a field's kind, the strict file check, and the
// markup (renderToStaticMarkup). JSX-importing, so excluded from tsconfig.node.json; bun runs it directly.
import { describe, expect, test } from "bun:test"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import type { ChangeInfo } from "../vendor/voxloom-agent-client/src/index.ts"
import { toChangeView } from "../src/main/project.ts"
import { checkSecretFile, displayFileName } from "../src/main/secret-file.ts"
import type { ChangeFieldView, SecureRequestView } from "../src/shared/model.ts"
import { SecureFields } from "../src/renderer/secure/secure-fields.tsx"
import { canSubmit, initialSecure, secureReducer, valuesToSend, type SecureState } from "../src/renderer/state/secure-input.ts"
import { ChangeCard } from "../src/renderer/components/ChangeCard.tsx"
import { changeInfo } from "./fakes.ts"

const FILE: ChangeFieldView = { name: "file:cert", label: "密钥文件 cert", secret: true, kind: "file" }
const TOKEN: ChangeFieldView = { name: "env:TOKEN", label: "环境变量 TOKEN", secret: true }
const request = (extra: Partial<SecureRequestView> = {}): SecureRequestView => ({ requestId: "r1", summary: "Add MCP server", items: [], fields: [FILE, TOKEN], expiresAt: 10_000, ...extra })
const reduce = (actions: Parameters<typeof secureReducer>[1][], from: SecureState = initialSecure) => actions.reduce(secureReducer, from)
const noop = () => undefined

describe("the secure window's reducer with a file field", () => {
  test("a loaded file counts as filled and is not sent; typed text is sent; loading replaces typed text; clearing makes the field empty again", () => {
    let s = reduce([{ type: "loaded", request: request() }, { type: "edit", name: "env:TOKEN", value: "tok" }])
    expect(canSubmit(s)).toBe(false)
    s = reduce([{ type: "file_chosen", field: "file:cert", outcome: { status: "loaded", name: "cert.pem", bytes: 2150 } }], s)
    expect(canSubmit(s)).toBe(true)
    expect(s.phase === "form" && s.files).toEqual({ "file:cert": { name: "cert.pem", bytes: 2150 } })
    expect(valuesToSend(s as never)).toEqual({ "env:TOKEN": "tok" })
    // typing into a loaded field does nothing: it has one source
    expect((reduce([{ type: "edit", name: "file:cert", value: "x" }], s) as never as { values: Record<string, string> }).values["file:cert"]).toBe("")
    s = reduce([{ type: "file_cleared", field: "file:cert" }], s)
    expect(canSubmit(s)).toBe(false)
    s = reduce([{ type: "edit", name: "file:cert", value: "a\nb" }, { type: "file_chosen", field: "file:cert", outcome: { status: "loaded", name: "c", bytes: 1 } }], s)
    expect(s.phase === "form" && s.values["file:cert"]).toBe("")
  })
  test("pasted text over 64 KiB (by bytes) cannot be submitted", () => {
    const s = reduce([{ type: "loaded", request: request({ fields: [FILE] }) }, { type: "edit", name: "file:cert", value: "中".repeat(22_000) }])
    expect(canSubmit(s)).toBe(false)
    expect(canSubmit(reduce([{ type: "edit", name: "file:cert", value: "中".repeat(20_000) }], s))).toBe(true)
  })
  test("a refused file shows why and keeps the form; cancelled changes nothing; only a file field can take one", () => {
    const base = reduce([{ type: "loaded", request: request() }])
    const refused = reduce([{ type: "file_chosen", field: "file:cert", outcome: { status: "too_large", message: "too big" } }], base)
    expect(refused.phase === "form" && refused.error).toBe("too big")
    expect(reduce([{ type: "file_chosen", field: "file:cert", outcome: { status: "cancelled" } }], base)).toEqual(base)
    expect(reduce([{ type: "file_chosen", field: "env:TOKEN", outcome: { status: "loaded", name: "x", bytes: 1 } }], base)).toEqual(base)
  })
  test("the file marks survive a re-read of the same request and a changed Change; success, cancel, expiry and a settled Change leave none", () => {
    const loaded = reduce([{ type: "loaded", request: request() }, { type: "file_chosen", field: "file:cert", outcome: { status: "loaded", name: "c.pem", bytes: 9 } }])
    expect(reduce([{ type: "loaded", request: request({ loaded: { "file:cert": { name: "c.pem", bytes: 9 } } }) }], loaded)).toBe(loaded)
    const submitting = reduce([{ type: "edit", name: "env:TOKEN", value: "t" }, { type: "submit" }], loaded)
    expect(submitting.phase).toBe("submitting")
    const changed = reduce([{ type: "submitted", outcome: { status: "changed", request: request({ requestId: "r1", loaded: { "file:cert": { name: "c.pem", bytes: 9 } } }) } }], submitting)
    expect(changed.phase === "form" && changed.files).toEqual({ "file:cert": { name: "c.pem", bytes: 9 } })
    for (const end of [{ type: "cancel" }, { type: "tick", now: 20_000 }] as const) expect(reduce([end], loaded)).toMatchObject({ phase: "finished" })
    expect(JSON.stringify(reduce([{ type: "submitted", outcome: { status: "done" } }], submitting))).not.toContain("c.pem")
  })
})

describe("the field's kind in the projection", () => {
  const info = (fields: unknown): ChangeInfo => changeInfo({ fields: fields as never })
  test("a file field keeps its kind; an unknown kind is dropped to an ordinary field; no content or path exists in the view", () => {
    const view = toChangeView(info([{ name: "file:cert", label: "cert", secret: true, kind: "file" }, { name: "env:T", label: "t", secret: true }, { name: "x", label: "x", secret: true, kind: "weird" }]))
    expect(view.fields).toEqual([{ name: "file:cert", label: "cert", secret: true, kind: "file" }, { name: "env:T", label: "t", secret: true }, { name: "x", label: "x", secret: true }])
  })
  test("the card says a field is a file", () => {
    const view = toChangeView(info([{ name: "file:cert", label: "密钥文件 cert", secret: true, kind: "file" }]))
    const html = renderToStaticMarkup(createElement(ChangeCard, { entry: { change: view, busy: null, notice: null }, now: 2_000, actions: { decide: noop, undo: noop, dismissNotice: noop, openSecure: noop } }))
    expect(html).toContain("密钥文件 cert (a file)")
  })
})

describe("the strict file check (main process)", () => {
  const enc = (text: string) => new TextEncoder().encode(text)
  test("UTF-8 text of at most 64 KiB passes; binary, NUL, invalid UTF-8, blank and oversize do not", () => {
    expect(checkSecretFile(enc("-----BEGIN-----\n中文\n"))).toEqual({ ok: true, content: "-----BEGIN-----\n中文\n", bytes: enc("-----BEGIN-----\n中文\n").length })
    expect(checkSecretFile(new Uint8Array(65_536).fill(97))).toMatchObject({ ok: true, bytes: 65_536 })
    expect(checkSecretFile(new Uint8Array(65_537).fill(97))).toEqual({ ok: false, reason: "too_large" })
    expect(checkSecretFile(new Uint8Array([97, 0, 98]))).toEqual({ ok: false, reason: "not_text" })
    expect(checkSecretFile(new Uint8Array([0xff, 0xfe, 0x41]))).toEqual({ ok: false, reason: "not_text" })
    expect(checkSecretFile(enc(" \n\t"))).toEqual({ ok: false, reason: "empty" })
  })
  test("the shown name is a base name on one line, never a directory", () => {
    expect(displayFileName("/home/me/.ssh/id_ed25519")).toBe("id_ed25519")
    expect(displayFileName("/x/a\nb‮c.pem")).toBe("a b c.pem")
    expect(displayFileName("/x/" + "n".repeat(200)).length).toBe(80)
  })
})

describe("the secure window's fields (markup)", () => {
  const html = (props: Partial<Parameters<typeof SecureFields>[0]> = {}) => renderToStaticMarkup(createElement(SecureFields, { fields: [FILE, TOKEN], values: {}, files: {}, working: false, onEdit: noop, onChooseFile: noop, onClearFile: noop, ...props }))
  test("a file field is a masked monospace textarea with a byte counter and a Choose file button; an ordinary field starts masked with a Show toggle", () => {
    const out = html({ values: { "file:cert": "中文\n" } })
    expect(out).toContain("<textarea")
    expect(out).toContain('spellCheck="false"')
    expect(out).toContain('autoComplete="off"')
    expect(out).toContain("secret-file-text masked")
    expect(out).toContain("Choose file…")
    expect(out).toContain("7 B / 64 KiB")
    expect(out).toMatch(/<input[^>]*type="password"[^>]* name="env:TOKEN"/)
    expect(out).toContain('aria-label="Show 环境变量 TOKEN"')
    expect(out).not.toMatch(/<input[^>]* name="file:cert"/)
  })
  test("an ordinary secret field reports its length and warns on leading or trailing whitespace", () => {
    expect(html({ values: { "env:TOKEN": "a".repeat(20) } })).toContain("20 chars")
    const padded = html({ values: { "env:TOKEN": " secret-token\n" } })
    expect(padded).toContain("14 chars")
    expect(padded).toContain("leading or trailing whitespace")
  })
  test("a loaded file shows its name and size and a Clear button, and no textarea and no content", () => {
    const out = html({ files: { "file:cert": { name: "cert.pem", bytes: 2150 } } })
    expect(out).toContain("cert.pem · 2.1 KB loaded")
    expect(out).toContain(">Clear<")
    expect(out).not.toContain("<textarea")
    expect(out).not.toContain("Choose file")
  })
  test("while submitting the controls are disabled; a value over the limit is flagged", () => {
    const out = html({ working: true, values: { "file:cert": "a" } })
    expect(out.match(/<button[^>]*disabled/g)?.length).toBeGreaterThanOrEqual(3)
    expect(html({ values: { "file:cert": "a".repeat(65_537) } })).toContain('aria-invalid="true"')
  })
})
