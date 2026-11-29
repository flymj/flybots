import { engineWords } from "../../shared/engine-words.ts"
import { useEffect, useState } from "react"
import type { A2aImportConfirmOutcome, A2aImportPreviewView, A2aImportSourcePayload, BotView } from "../../shared/model.ts"
import { Modal } from "./BundleDialogs.tsx"
import { QcaSetupForm } from "./QcaSetup.tsx"

interface Props {
  open: boolean
  bot: BotView | null
  onClose(): void
  onChooseLocalBundle(botId: string): void
  onRemoteImported(outcome: A2aImportConfirmOutcome, botId: string): void
}

type Step = "choose" | "loading" | "preview" | "importing" | "done" | "failed"

/**
 * Unified symmetrical import dialog: lets the user add either a remote A2A Agent (runs on the provider,
 * via clipboard connection, `.a2a.json` file, or A2A Card URL) or a local `.vxagent` copy.
 */
export function ImportAgentDialog({ open, bot, onClose, onChooseLocalBundle, onRemoteImported }: Props) {
  const [tab, setTab] = useState<"remote" | "local" | "qca">("remote")
  const [qcaBusy, setQcaBusy] = useState(false)
  const [step, setStep] = useState<Step>("choose")
  const [cardUrl, setCardUrl] = useState("")
  const [urlAllowPrivate, setUrlAllowPrivate] = useState(false)
  const [urlRequiresKey, setUrlRequiresKey] = useState(false)
  const [preview, setPreview] = useState<A2aImportPreviewView | null>(null)
  const [alias, setAlias] = useState("")
  const [allowPrivateConfirmed, setAllowPrivateConfirmed] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [doneText, setDoneText] = useState<string | null>(null)

  const releasePreviewHandle = (target: A2aImportPreviewView | null): void => {
    if (target !== null) void window.flybots.cancelA2aImport(target.handle)
  }

  useEffect(() => {
    if (!open) return
    setTab("remote")
    setStep("choose")
    setCardUrl("")
    setUrlAllowPrivate(false)
    setUrlRequiresKey(false)
    setPreview(null)
    setAlias("")
    setAllowPrivateConfirmed(false)
    setError(null)
    setDoneText(null)
  }, [open])

  if (!open || bot === null) return null

  const busy = qcaBusy || step === "loading" || step === "importing"
  const supportsBundles = bot.capabilities?.bundles === true

  const close = (): void => {
    releasePreviewHandle(preview)
    setPreview(null)
    onClose()
  }

  const runPreview = async (source: A2aImportSourcePayload): Promise<void> => {
    releasePreviewHandle(preview)
    setPreview(null)
    setStep("loading")
    setError(null)
    const r = await window.flybots.previewA2aImport(source)
    if (!r.ok) { setStep("failed"); setError(r.error.message); return }
    if (r.value.status === "cancelled") { setStep("choose"); return }
    const next = r.value.preview
    setPreview(next)
    setAlias(next.name)
    setAllowPrivateConfirmed(source.mode === "url" ? source.allowPrivate : false)
    setStep("preview")
  }

  const confirm = async (): Promise<void> => {
    if (preview === null || alias.trim() === "") return
    if (preview.isPrivateAddress && !allowPrivateConfirmed) return
    setStep("importing")
    setError(null)
    const r = await window.flybots.confirmA2aImport({
      handle: preview.handle,
      name: alias.trim(),
      allowPrivate: preview.isPrivateAddress ? allowPrivateConfirmed : false,
    })
    setPreview(null)
    if (!r.ok) { setStep("failed"); setError(r.error.message); return }
    onRemoteImported(r.value, bot.id)
    if (r.value.status === "awaiting_key") {
      setDoneText("Enter the access key in the secure window to finish adding this Agent.")
    } else if (r.value.status === "busy") {
      setDoneText(r.value.message)
    } else if (r.value.status === "imported_agent") {
      setDoneText(`Connected “${r.value.name}”.`)
    } else {
      setDoneText(`Connected “${r.value.bot.name}”.`)
    }
    setStep("done")
  }

  const resetToChoose = (): void => {
    releasePreviewHandle(preview)
    setPreview(null)
    setError(null)
    setStep("choose")
  }

  return (
    <Modal title="Import Agent" busy={busy} onClose={close}>
      {step === "choose" && !qcaBusy && (
        <div className="choices" role="tablist" aria-label="Import kind">
          <button type="button" role="tab" aria-selected={tab === "remote"} className={tab === "remote" ? "primary" : ""} onClick={() => setTab("remote")}>
            Remote A2A Agent
          </button>
          <button type="button" role="tab" aria-selected={tab === "qca"} className={tab === "qca" ? "primary" : ""} onClick={() => setTab("qca")}>Qoder Cloud Agent</button>
          <button type="button" role="tab" aria-selected={tab === "local"} className={tab === "local" ? "primary" : ""} onClick={() => setTab("local")}>
            Local .vxagent copy
          </button>
        </div>
      )}

      {tab === "qca" && <QcaSetupForm onClose={close} busy={qcaBusy} setBusy={setQcaBusy} onConnected={connected => { onRemoteImported({ status: "imported_bot", bot: connected }, bot.id); close() }} />}
      {tab === "local" && step === "choose" && (
        <div className="form">
          <p className="muted">Imports a local copy from a <code>.vxagent</code> bundle file. It runs on {bot.server ? bot.name : "this machine"} with your models, skills, and tools.</p>
          {!supportsBundles ? (
            <p className="note warn">{engineWords("This VoxLoom does not support .vxagent bundles (update with voxloom update).")}</p>
          ) : (
            <div className="choices">
              <button type="button" className="primary" onClick={() => { close(); onChooseLocalBundle(bot.id) }}>Choose .vxagent file…</button>
              <button type="button" onClick={close}>Cancel</button>
            </div>
          )}
          {!supportsBundles && <div className="choices"><button type="button" onClick={close}>Close</button></div>}
        </div>
      )}

      {tab === "remote" && step === "choose" && (
        <div className="form">
          <p className="muted">Connects to an Agent hosted by another person or machine over A2A. Execution, model, and tools stay on the remote provider.</p>
          <div className="choices">
            <button type="button" className="primary" onClick={() => { void runPreview({ botId: bot.id, mode: "clipboard" }) }}>Paste from clipboard</button>
            <button type="button" onClick={() => { void runPreview({ botId: bot.id, mode: "file" }) }}>Open .a2a.json file…</button>
          </div>
          <form className="form" onSubmit={(event) => {
            event.preventDefault()
            void runPreview({ botId: bot.id, mode: "url", cardUrl: cardUrl.trim(), allowPrivate: urlAllowPrivate, requiresKey: urlRequiresKey })
          }}>
            <p className="card-title">Or enter an A2A URL</p>
            <label>A2A Agent URL
              <input type="text" value={cardUrl} placeholder="https://host/a2a/agents/ID" autoComplete="off" spellCheck={false} onChange={(e) => setCardUrl(e.target.value)} />
            </label>
            <label className="toggle">
              <input type="checkbox" checked={urlAllowPrivate} onChange={(e) => setUrlAllowPrivate(e.target.checked)} />
              <span>Allow private / LAN address</span>
            </label>
            <label className="toggle">
              <input type="checkbox" checked={urlRequiresKey} onChange={(e) => setUrlRequiresKey(e.target.checked)} />
              <span>Requires access key (entered in secure window)</span>
            </label>
            <div className="choices">
              <button type="submit" disabled={cardUrl.trim() === ""}>Preview Agent</button>
              <button type="button" onClick={close}>Cancel</button>
            </div>
          </form>
        </div>
      )}

      {tab === "remote" && step === "loading" && <p role="status">Reading and checking remote A2A Agent…</p>}

      {tab === "remote" && step === "preview" && preview !== null && (
        <div className="form">
          <p className="note">Runs remotely on <strong>{preview.host}</strong>. Model, tools, and execution stay on the remote provider.</p>
          <p className="muted">{preview.backendMode === "first_class" ? `This connection will be added to ${bot.name}.` : "This connection will be added as a separate bot in Flybots."}</p>
          <label>Name in Flybots
            <input type="text" value={alias} maxLength={80} onChange={(e) => setAlias(e.target.value)} />
          </label>
          <div className="choices">
            <span className="chip">{preview.pinned ? `TLS pinned (${preview.pinFingerprint ?? ""})` : "Standard HTTPS"}</span>
            <span className="chip">{preview.keyVerified ? "Key verified" : preview.hasKey ? "Connection key attached" : preview.requiresSecureKey ? "Key entered in secure window" : "No key"}</span>
            <span className="chip">{preview.streaming ? "Streaming" : "Whole messages"}</span>
          </div>
          {preview.description !== "" && <p className="card-text">{preview.description}</p>}
          {preview.skills.length > 0 && (
            <section className="plan-section">
              <p className="card-title">Declared skills ({preview.skills.length})</p>
              <ul>{preview.skills.map((skill) => <li key={skill.id}><strong>{skill.name}</strong>{skill.description !== "" ? ` — ${skill.description}` : ""}</li>)}</ul>
            </section>
          )}
          {preview.isPrivateAddress && (
            <div className="card">
              <p className="note warn">This endpoint points to a private or LAN address (<code>{preview.host}</code>).</p>
              <label className="toggle">
                <input type="checkbox" checked={allowPrivateConfirmed} onChange={(e) => setAllowPrivateConfirmed(e.target.checked)} />
                <span>I confirm connecting to this private / LAN address</span>
              </label>
            </div>
          )}
          <div className="choices">
            <button type="button" className="primary" disabled={alias.trim() === "" || (preview.isPrivateAddress && !allowPrivateConfirmed)} onClick={() => { void confirm() }}>Import</button>
            <button type="button" onClick={resetToChoose}>Back</button>
            <button type="button" onClick={close}>Cancel</button>
          </div>
        </div>
      )}

      {tab === "remote" && step === "importing" && <p role="status">Importing A2A Agent…</p>}

      {tab === "remote" && step === "done" && (
        <>
          <p role="status">{doneText}</p>
          <div className="choices"><button type="button" className="primary" onClick={close}>Close</button></div>
        </>
      )}

      {tab === "remote" && step === "failed" && (
        <>
          <p className="note warn" role="alert">{error}</p>
          <div className="choices">
            <button type="button" onClick={resetToChoose}>Try again</button>
            <button type="button" onClick={close}>Close</button>
          </div>
        </>
      )}
    </Modal>
  )
}
