// The secure-input window's page (design D4). It shows the host-written facts of one Change and a masked input per declared field, and
// nothing else: no chat, no other app state. The typed values live in this component's reducer state and are sent once, through the one
// submit call; every way out of the form empties them (see state/secure-input.ts).
import { useCallback, useEffect, useReducer, useRef } from "react"
import { ChangeItems } from "../components/ChangeCard.tsx"
import { canSubmit, expiryText, initialSecure, secureReducer, valuesToSend } from "../state/secure-input.ts"
import { SecureFields } from "./secure-fields.tsx"
import { useNow } from "../hooks/use-now.ts"

export function SecureApp() {
  const [state, dispatch] = useReducer(secureReducer, initialSecure)
  const now = useNow(1_000)
  const latest = useRef(state)
  latest.current = state

  const load = useCallback(async () => {
    const r = await window.flybots.secureRequest()
    dispatch(r.ok ? { type: "loaded", request: r.value } : { type: "load_failed", error: r.error })
  }, [])
  useEffect(() => { void load(); return window.flybots.onSecureRequested(() => { void load() }) }, [load])
  useEffect(() => { dispatch({ type: "tick", now }) }, [now])

  const submit = useCallback(async () => {
    const current = latest.current
    if (current.phase !== "form" || !canSubmit(current)) return
    const requestId = current.request.requestId
    // Only what was typed: the content of a chosen file is held by the main process and is merged there.
    const values = valuesToSend(current)
    dispatch({ type: "submit" })
    const r = await window.flybots.secureSubmit(requestId, values)
    dispatch(r.ok ? { type: "submitted", outcome: r.value } : { type: "submit_failed", error: r.error })
  }, [])

  const chooseFile = useCallback(async (field: string) => {
    const current = latest.current
    if (current.phase !== "form") return
    const r = await window.flybots.secureChooseFile(current.request.requestId, field)
    dispatch(r.ok ? { type: "file_chosen", field, outcome: r.value } : { type: "file_failed", error: r.error })
  }, [])

  const cancel = useCallback(() => {
    const current = latest.current
    if (current.phase === "form" || current.phase === "submitting") { dispatch({ type: "cancel" }); void window.flybots.secureCancel(current.request.requestId) }
    else if (current.phase === "finished" && current.requestId !== null) void window.flybots.secureCancel(current.requestId)
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === "Escape") cancel() }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [cancel])

  if (state.phase === "loading") return <main className="secure card"><p role="status">Opening…</p></main>
  if (state.phase === "none") return <main className="secure card"><h1>Nothing to enter</h1><p>There is nothing to enter here. Close this window and start again from Flybots.</p></main>
  if (state.phase === "finished") {
    return (
      <main className="secure card">
        <h1>{state.kind === "done" ? "Done" : state.kind === "cancelled" ? "Cancelled" : state.kind === "expired" ? "Expired" : "Not applied"}</h1>
        <p role="status">{state.message}</p>
        {state.kind !== "done" && <div className="choices"><button className="primary" onClick={cancel}>Close</button></div>}
      </main>
    )
  }
  const { request } = state
  const working = state.phase === "submitting"
  const chinese = request.purpose === "account" || request.purpose === "voice_key"
  return (
    <main className="secure card">
      <h1>{request.purpose === "account" ? "输入密码" : request.purpose === "voice_key" ? "输入 API 密钥" : "Enter a value only you can type"}</h1>
      <p className="muted">{request.purpose === "qoder_pat" ? "Flybots verifies this token with Qoder and saves it encrypted on this device for future assistants. Only enter it here." : request.purpose === "voice_key" ? "密钥加密保存在这台电脑上，不会出现在对话里。" : request.purpose === "account" ? "密码只用于这一次，不会出现在对话里，Flybots 也不保存。" : request.purpose === "qca_connection" ? "Flybots sends this credential to the named Qoder Vault. It stays out of chat and Flybots keeps no copy." : "This window is separate from the chat. What you type goes to VoxLoom once, when you approve, and is not kept by Flybots."}</p>
      <p className="card-text" data-testid="secure-summary">{request.summary}</p>
      <ChangeItems items={request.items} />
      {state.phase === "form" && state.notice !== null && <p className="note warn" role="alert">{state.notice}</p>}
      <form onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <SecureFields
          key={request.requestId}
          fields={request.fields} values={state.values} files={state.files} working={working}
          onEdit={(name, value) => dispatch({ type: "edit", name, value })}
          onChooseFile={(name) => { void chooseFile(name) }}
          onClearFile={(name) => { dispatch({ type: "file_cleared", field: name }); void window.flybots.secureClearFile(request.requestId, name) }}
        />
        {state.phase === "form" && state.error !== null && <p className="note warn" role="alert">{state.error}</p>}
        <p className="muted">{expiryText(request.expiresAt, now)}</p>
        <div className="choices">
          <button type="submit" className="primary" disabled={working || !canSubmit(state)}>{chinese ? working ? "正在处理…" : "确定" : working ? "Approving…" : "Approve and send"}</button>
          <button type="button" disabled={working} onClick={cancel}>{chinese ? "取消" : "Cancel"}</button>
        </div>
      </form>
    </main>
  )
}
