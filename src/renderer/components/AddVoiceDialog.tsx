import { useEffect, useState } from "react"
import { VOICE_PRESETS, VOICE_PROTOCOLS, type VoiceProtocol } from "../../shared/voice.ts"
import { Modal } from "./BundleDialogs.tsx"
import { Segments } from "./SettingsKit.tsx"
import { VoiceField } from "./VoiceProviderPane.tsx"

/** Adds a realtime voice provider. Its key is typed in the secure-input window, and nothing is saved before that. */
export function AddVoiceDialog({ onClose, onAdded }: { onClose(): void; onAdded(): void }) {
  const [protocol, setProtocol] = useState<VoiceProtocol>("qwen")
  const preset = VOICE_PRESETS[protocol]
  const [label, setLabel] = useState(preset.label)
  const [url, setUrl] = useState(preset.url)
  const [model, setModel] = useState(preset.models[0]!)
  const [voice, setVoice] = useState(preset.voice)
  const [waiting, setWaiting] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const choose = (next: VoiceProtocol): void => {
    const p = VOICE_PRESETS[next]
    setProtocol(next); setLabel(p.label); setUrl(p.url); setModel(p.models[0]!); setVoice(p.voice); setError(null)
  }

  useEffect(() => waiting === null ? undefined : window.flybots.onSecureEnded((ended) => {
    if (ended.changeId !== waiting) return
    if (ended.status === "applied") { onAdded(); return }
    setWaiting(null)
    setError(ended.message)
  }), [waiting, onAdded])

  const busy = saving || waiting !== null
  const complete = [label, url, model, voice].every((value) => value.trim() !== "")
  const submit = async (): Promise<void> => {
    setSaving(true); setError(null)
    const r = await window.flybots.saveVoiceProvider({ protocol, label: label.trim(), url: url.trim(), models: [model.trim()], voice: voice.trim() })
    setSaving(false)
    if (!r.ok) setError(r.error.message)
    else if (r.value.status === "busy") setError(r.value.message)
    else if (r.value.status === "awaiting_key") setWaiting(r.value.changeId)
  }

  return (
    <Modal title="添加实时语音模型" busy={busy} onClose={onClose}>
      <form className="settings-form" onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <p className="muted">配置好以后，对话的输入框旁边会出现通话按钮。语音模型负责听和说，要办的事交给当前的 Agent。</p>
        <Segments<VoiceProtocol> label="服务商" value={protocol} onChange={choose} options={VOICE_PROTOCOLS.map((value) => ({ value, label: VOICE_PRESETS[value].name, disabled: busy }))} />
        <label className="field"><span>模型 ID</span>
          <input type="text" list="voice-models" value={model} disabled={busy} maxLength={200} spellCheck={false} onChange={(event) => setModel(event.target.value)} />
          <datalist id="voice-models">{preset.models.map((id) => <option key={id} value={id} />)}</datalist>
        </label>
        <VoiceField voice={voice} voices={preset.voices} disabled={busy} onChange={setVoice} />
        <label className="field"><span>名称</span><input type="text" value={label} disabled={busy} maxLength={80} onChange={(event) => setLabel(event.target.value)} /></label>
        <label className="field"><span>接口地址</span><input type="text" value={url} disabled={busy} spellCheck={false} onChange={(event) => setUrl(event.target.value)} /><span className="muted field-hint">{preset.urlHint}</span></label>
        {error !== null && <p className="note warn" role="alert">{error}</p>}
        {waiting !== null && <p className="muted" role="status">请在弹出的安全窗口里输入 API 密钥。</p>}
        <div className="settings-modal-foot">
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button type="submit" className="primary" disabled={busy || !complete}>下一步：输入密钥</button>
        </div>
      </form>
    </Modal>
  )
}
