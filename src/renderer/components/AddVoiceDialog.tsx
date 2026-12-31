import { useEffect, useState } from "react"
import { VOICE_PRESET_LIST, type VoicePresetId } from "../../shared/voice.ts"
import { Modal } from "./BundleDialogs.tsx"
import { Segments } from "./SettingsKit.tsx"
import { servicesOf } from "../../shared/provider-services.ts"
import { useKeySource } from "../hooks/use-key-source.ts"
import { KeySourceField } from "./KeySourceField.tsx"
import { VoiceField } from "./VoiceProviderPane.tsx"

const CUSTOM_OPTION = "__custom__"

/**
 * Adds a realtime voice provider: with the key of a configured chat provider (`botId`: the engine that keeps it), or with one of its own, which is
 * typed in the secure-input window; nothing is saved before that.
 */
export function AddVoiceDialog({ botId = null, onClose, onAdded }: { botId?: string | null; onClose(): void; onAdded(): void }) {
  const keys = useKeySource(botId, "voice")
  const shared = keys.source
  const [presetId, setPresetId] = useState<VoicePresetId>("qwen-token-plan")
  const preset = VOICE_PRESET_LIST.find((entry) => entry.id === presetId) ?? VOICE_PRESET_LIST[0]!
  const [label, setLabel] = useState(preset.label)
  const [url, setUrl] = useState(preset.url)
  const [model, setModel] = useState(preset.models[0]!)
  const [customModel, setCustomModel] = useState(false)
  const [voice, setVoice] = useState(preset.voice)
  const [waiting, setWaiting] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const choose = (nextId: VoicePresetId): void => {
    const p = VOICE_PRESET_LIST.find((entry) => entry.id === nextId) ?? VOICE_PRESET_LIST[0]!
    setPresetId(nextId); setLabel(p.label); setUrl(p.url); setModel(p.models[0]!); setCustomModel(false); setVoice(p.voice); setError(null)
  }

  // A chosen provider says which service it is and what it is called; the model is one it has.
  useEffect(() => {
    if (shared === null) return
    const service = servicesOf(shared)!
    choose(service.voice!.protocol)
    setLabel(shared.label); setUrl(service.voice!.url)
    if (!service.official) setModel("")
  }, [shared?.providerId])
  useEffect(() => { if (shared !== null && keys.found?.[0] !== undefined) setModel(keys.found[0]) }, [keys.found])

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
    const r = await window.flybots.saveVoiceProvider({ protocol: preset.protocol, label: label.trim(), url: url.trim(), models: [model.trim()], voice: voice.trim(), ...(shared === null || botId === null ? {} : { from: { botId, providerId: shared.providerId } }) })
    setSaving(false)
    if (!r.ok) setError(r.error.message)
    else if (r.value.status === "busy") setError(r.value.message)
    else if (r.value.status === "awaiting_key") setWaiting(r.value.changeId)
    else onAdded()
  }

  const availableModels = keys.found?.length ? [...keys.found] : [...preset.models]
  const selectModelValue = !customModel && availableModels.includes(model) ? model : CUSTOM_OPTION

  return (
    <Modal title="添加实时语音模型" busy={busy} onClose={onClose}>
      <form className="settings-form" onSubmit={(event) => { event.preventDefault(); void submit() }}>
        <p className="muted">配置好以后，对话的输入框旁边会出现通话按钮。语音模型负责听和说，要办的事交给当前的 Agent。</p>
        <KeySourceField state={keys} disabled={busy} />
        {shared === null && <Segments<VoicePresetId> label="服务商" value={presetId} onChange={choose} options={VOICE_PRESET_LIST.map((entry) => ({ value: entry.id, label: entry.name, disabled: busy }))} />}
        <label className="field"><span>模型</span>
          <select value={selectModelValue} disabled={busy} onChange={(event) => {
            const next = event.target.value
            if (next === CUSTOM_OPTION) setCustomModel(true)
            else { setCustomModel(false); setModel(next) }
          }}>
            {availableModels.map((id) => <option key={id} value={id}>{id}</option>)}
            <option value={CUSTOM_OPTION}>自定义模型…</option>
          </select>
          {(customModel || !availableModels.includes(model)) && (
            <input type="text" value={model} disabled={busy} maxLength={200} spellCheck={false} placeholder={preset.models[0]} onChange={(event) => setModel(event.target.value)} />
          )}
          {shared !== null && !servicesOf(shared)!.official && <span className="muted field-hint">{keys.found === null ? "正在读取它的模型…" : keys.found.length === 0 ? "没有在它的模型列表里认出实时语音模型。如果你确定它有，可以直接填写。" : ""}</span>}
        </label>
        <VoiceField voice={voice} voices={preset.voices} disabled={busy} onChange={setVoice} />
        <label className="field"><span>名称</span><input type="text" value={label} disabled={busy} maxLength={80} onChange={(event) => setLabel(event.target.value)} /></label>
        {shared === null && <label className="field"><span>接口地址</span><input type="text" value={url} disabled={busy} spellCheck={false} onChange={(event) => setUrl(event.target.value)} /><span className="muted field-hint">{preset.urlHint}</span></label>}
        {error !== null && <p className="note warn" role="alert">{error}</p>}
        {waiting !== null && <p className="muted" role="status">请在弹出的安全窗口里输入 API 密钥。</p>}
        <div className="settings-modal-foot">
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button type="submit" className="primary" disabled={busy || !complete || keys.sources === null}>{shared === null ? "下一步：输入密钥" : "添加"}</button>
        </div>
      </form>
    </Modal>
  )
}
