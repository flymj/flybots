import { useEffect, useRef, useState } from "react"
import { Icon } from "../../shared/Icon.tsx"
import { engineWords } from "../../shared/engine-words.ts"
import type { ContactPreviewView, ContactsView } from "../../shared/contacts.ts"
import type { JoinPreviewView } from "../../shared/group-people.ts"
import type { A2aImportConfirmOutcome, A2aImportPreviewView } from "../../shared/model.ts"
import { Modal } from "./BundleDialogs.tsx"
import { Portrait } from "./ContactsPanel.tsx"
import { JoinConsentCard, type JoinChoice } from "./JoinGroupDialog.tsx"

export type CardKind = "a2a" | "contact" | "group" | "pm" | "empty" | "unknown"

/** Pure client-side classification for text the user explicitly pasted into the box. */
export function detectPastedCardKind(text: string): CardKind {
  const trimmed = text.trim()
  if (trimmed === "") return "empty"
  const compact = trimmed.replace(/\s+/gu, "")
  if (compact.startsWith("vxa1_")) return "a2a"
  if (compact.startsWith("vxc1_")) return "contact"
  if (compact.startsWith("vxgi1_")) return "group"
  if (compact.startsWith("fly.pm.v1.")) return "pm"
  if (trimmed.startsWith("{") && trimmed.includes('"flybots.a2a.v1"')) return "a2a"
  return "unknown"
}

interface Props {
  open: boolean
  botId: string
  onClose(): void
  onAgentImported(outcome: A2aImportConfirmOutcome, botId: string): void
  onPmImported?(contactId: string): void
  onContactAdded(view: ContactsView, message: string): void
  onGroupJoined(botId: string, groupId: string): void
}

type Stage =
  | { kind: "input" }
  | { kind: "loading" }
  | { kind: "a2a"; preview: A2aImportPreviewView; name: string }
  | { kind: "contact"; preview: ContactPreviewView }
  | { kind: "group"; preview: JoinPreviewView; choice: JoinChoice }

export function PasteCardDialog(props: Props) {
  return props.open ? <OpenPasteCard key={props.botId} {...props} /> : null
}

function OpenPasteCard({ botId, onClose, onAgentImported, onPmImported, onContactAdded, onGroupJoined }: Props) {
  const [text, setText] = useState("")
  const [stage, setStage] = useState<Stage>({ kind: "input" })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const heldRef = useRef<{ kind: "a2a" | "contact"; handle: string } | null>(null)
  const seqRef = useRef(0)

  const releaseHeld = (): void => {
    const held = heldRef.current
    heldRef.current = null
    if (held === null) return
    if (held.kind === "a2a") void window.flybots.cancelA2aImport(held.handle)
    else void window.flybots.discardContactCard(held.handle)
  }

  useEffect(() => () => { seqRef.current++; releaseHeld() }, [])

  const close = (): void => {
    if (busy) return
    seqRef.current++
    releaseHeld()
    onClose()
  }

  const back = (): void => {
    seqRef.current++
    releaseHeld()
    setError(null)
    setStage({ kind: "input" })
  }

  const previewKind = async (kind: CardKind, source: { mode: "clipboard" } | { mode: "text"; value: string }): Promise<void> => {
    if (kind === "empty") {
      setError(source.mode === "clipboard" ? "剪贴板是空的，请先复制名片。" : "请先粘贴名片。")
      return
    }
    if (kind === "unknown") {
      setError("未能识别这张名片。支持 Agent 名片（vxa1_）、好友名片（vxc1_）和团队名片（vxgi1_）。")
      return
    }
    const req = ++seqRef.current
    setBusy(true)
    setError(null)
    setStage({ kind: "loading" })

    if (kind === "a2a" || kind === "pm") {
      const r = await window.flybots.previewA2aImport(
        source.mode === "clipboard" ? { botId, mode: "clipboard" } : { botId, mode: "text", text: source.value },
      )
      if (req !== seqRef.current) {
        if (r.ok && r.value.status === "preview") void window.flybots.cancelA2aImport(r.value.preview.handle)
        return
      }
      setBusy(false)
      if (!r.ok) { setStage({ kind: "input" }); setError(engineWords(r.error.message)); return }
      if (r.value.status === "cancelled") { setStage({ kind: "input" }); return }
      if (r.value.status === "pm_imported") { onPmImported?.(r.value.contactId); onClose(); return }
      heldRef.current = { kind: "a2a", handle: r.value.preview.handle }
      setStage({ kind: "a2a", preview: r.value.preview, name: r.value.preview.name })
      return
    }

    if (kind === "contact") {
      const r = await window.flybots.previewContactCard(
        source.mode === "clipboard" ? { mode: "clipboard" } : { mode: "text", code: source.value },
      )
      if (req !== seqRef.current) {
        if (r.ok && r.value.status === "ready") void window.flybots.discardContactCard(r.value.preview.handle)
        return
      }
      setBusy(false)
      if (!r.ok) { setStage({ kind: "input" }); setError(engineWords(r.error.message)); return }
      if (r.value.status === "empty") { setStage({ kind: "input" }); setError("剪贴板是空的，请先复制好友名片。"); return }
      heldRef.current = { kind: "contact", handle: r.value.preview.handle }
      setStage({ kind: "contact", preview: r.value.preview })
      return
    }

    const r = await window.flybots.previewGroupInvitation({
      source: source.mode === "clipboard" ? { mode: "clipboard" } : { mode: "text", code: source.value },
      allowPrivate: true,
    })
    if (req !== seqRef.current) return
    setBusy(false)
    if (!r.ok) { setStage({ kind: "input" }); setError(engineWords(r.error.message)); return }
    if (r.value.status === "empty") { setStage({ kind: "input" }); setError("剪贴板是空的，请先复制团队名片。"); return }
    setStage({
      kind: "group",
      preview: r.value.preview,
      choice: { botId: r.value.preview.botId, agents: [], justMe: true },
    })
  }

  const readClipboard = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    const detected = await window.flybots.detectCardClipboard()
    if (!detected.ok) {
      setBusy(false)
      setError(engineWords(detected.error.message))
      return
    }
    setBusy(false)
    await previewKind(detected.value.kind, { mode: "clipboard" })
  }

  const submitText = async (): Promise<void> => {
    if (busy) return
    await previewKind(detectPastedCardKind(text), { mode: "text", value: text.trim() })
  }

  const confirmA2a = async (): Promise<void> => {
    if (stage.kind !== "a2a" || !stage.name.trim()) return
    const handle = stage.preview.handle
    heldRef.current = null
    setBusy(true)
    setError(null)
    const r = await window.flybots.confirmA2aImport({ handle, name: stage.name.trim(), allowPrivate: true })
    setBusy(false)
    if (!r.ok) {
      void window.flybots.cancelA2aImport(handle)
      setStage({ kind: "input" })
      setError(engineWords(r.error.message))
      return
    }
    onAgentImported(r.value, botId)
    onClose()
  }

  const confirmContact = async (): Promise<void> => {
    if (stage.kind !== "contact") return
    const { handle, name, fingerprint, existing } = stage.preview
    setBusy(true)
    setError(null)
    const r = await window.flybots.connectContact(handle, true)
    setBusy(false)
    if (!r.ok) {
      if (r.error.code !== "unavailable") { releaseHeld(); setStage({ kind: "input" }) }
      setError(engineWords(r.error.message))
      return
    }
    heldRef.current = null
    const added = r.value.contacts.find((c) => c.fingerprint === fingerprint && c.name === name)
    const msg = added?.state === "active"
      ? `已和 ${name} 互为好友！`
      : existing?.state === "pending_in" ? `已接受 ${name} 的申请。` : "已发送好友请求。"
    onContactAdded(r.value, msg)
    onClose()
  }

  const acceptGroup = async (): Promise<void> => {
    if (stage.kind !== "group") return
    setBusy(true)
    setError(null)
    const r = await window.flybots.acceptGroupInvitation({
      handle: stage.preview.handle,
      botId: stage.choice.botId,
      agents: stage.choice.agents,
      asHumanOnly: stage.choice.justMe,
    })
    setBusy(false)
    if (!r.ok) { setError(engineWords(r.error.message)); return }
    onGroupJoined(r.value.botId, r.value.groupId)
    onClose()
  }

  const declineGroup = async (): Promise<void> => {
    if (stage.kind !== "group") return
    setBusy(true)
    const r = await window.flybots.declineGroupInvitation(stage.preview.handle)
    setBusy(false)
    if (!r.ok) setError(engineWords(r.error.message))
    else onClose()
  }

  if (stage.kind === "group") {
    return (
      <JoinConsentCard
        preview={stage.preview}
        choice={stage.choice}
        busy={busy}
        error={error}
        onChoice={(choice) => setStage({ ...stage, choice })}
        onAccept={() => { void acceptGroup() }}
        onDecline={() => { void declineGroup() }}
        onClose={close}
      />
    )
  }

  if (stage.kind === "contact") {
    const state = stage.preview.existing?.state
    return (
      <Modal title="添加好友" busy={busy} onClose={close}>
        <div className="ct-dialog ct-stack">
          <div className="ct-profile">
            <Portrait name={stage.preview.name} />
            <div><strong>{stage.preview.name}</strong>{stage.preview.note && <p>{stage.preview.note}</p>}</div>
          </div>
          <details>
            <summary>核对设备指纹（可选）</summary>
            <p className="ct-print"><code>{stage.preview.fingerprint}</code></p>
          </details>
          {error && <p className="note warn" role="alert">{error}</p>}
          {state === "active" ? (
            <p className="ct-note">对方已是你的好友。</p>
          ) : (
            <div className="choices">
              <button type="button" className="primary" disabled={busy} onClick={() => { void confirmContact() }}>
                {state === "pending_in" ? "接受申请" : "立即加为好友"}
              </button>
              <button type="button" disabled={busy} onClick={back}>返回</button>
              <button type="button" disabled={busy} onClick={close}>关闭</button>
            </div>
          )}
          {state === "active" && <div className="choices"><button type="button" className="primary" onClick={close}>关闭</button></div>}
        </div>
      </Modal>
    )
  }

  if (stage.kind === "a2a") {
    return (
      <Modal title="导入 Agent" busy={busy} onClose={close}>
        <div className="transfer-pane transfer-import">
          <div className="transfer-fields">
            <label>显示名称
              <input type="text" autoFocus maxLength={80} value={stage.name} disabled={busy}
                onChange={(e) => setStage({ ...stage, name: e.target.value })}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.nativeEvent.isComposing && stage.name.trim()) void confirmA2a() }} />
            </label>
            {stage.preview.description !== "" && <p className="muted">{stage.preview.description}</p>}
            {stage.preview.skills.length > 0 && (
              <div className="choices">
                {stage.preview.skills.slice(0, 8).map((skill) => <span key={skill.id} className="chip">{skill.name}</span>)}
              </div>
            )}
          </div>
          {error && <p className="note warn" role="alert">{error}</p>}
          <div className="transfer-footer">
            <button type="button" className="transfer-link" disabled={busy} onClick={back}><Icon name="arrow-left" size={15} />返回</button>
            <button type="button" disabled={busy} onClick={close}>取消</button>
            <button type="button" className="primary" disabled={busy || !stage.name.trim()} onClick={() => { void confirmA2a() }}>确认导入</button>
          </div>
        </div>
      </Modal>
    )
  }

  return (
    <Modal title="粘贴名片" busy={busy} onClose={close}>
      <div className="transfer-pane transfer-import">
        {stage.kind === "loading" ? (
          <p role="status">正在识别并连接名片…</p>
        ) : (
          <>
            <p>支持 Agent 名片（<code>vxa1_</code>）、好友名片（<code>vxc1_</code>）和团队名片（<code>vxgi1_</code>），粘贴后自动识别。</p>
            <div className="transfer-fields">
              <button type="button" className="primary transfer-action" disabled={busy} onClick={() => { void readClipboard() }}>
                <Icon name="copy" size={16} />从剪贴板一键读取
              </button>
              <textarea
                rows={3}
                autoFocus
                aria-label="名片内容"
                placeholder="粘贴 vxa1_ / vxc1_ / vxgi1_ 名片"
                autoComplete="off"
                spellCheck={false}
                value={text}
                disabled={busy}
                onChange={(e) => { setText(e.target.value); setError(null) }}
                onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && text.trim()) { e.preventDefault(); void submitText() } }}
              />
            </div>
            {error && <p className="note warn" role="alert">{error}</p>}
            <div className="transfer-footer">
              <button type="button" disabled={busy} onClick={close}>取消</button>
              <button type="button" className="primary" disabled={busy || !text.trim()} onClick={() => { void submitText() }}>识别名片</button>
            </div>
          </>
        )}
      </div>
    </Modal>
  )
}
