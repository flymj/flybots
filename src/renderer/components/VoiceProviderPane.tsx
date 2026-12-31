import { useState } from "react"
import { VOICE_PRESETS, type VoiceDefault, type VoiceProviderView } from "../../shared/voice.ts"
import { hostOf, withManualModel } from "../state/model-config.ts"
import { PagedTable } from "./PagedTable.tsx"
import { KeyLine } from "./KeyLine.tsx"
import { Pill, RemoveButton, Segments } from "./SettingsKit.tsx"

export interface VoiceDraft { label: string; url: string; models: string[]; voice: string }
export const voiceDraftOf = (p: VoiceProviderView): VoiceDraft => ({ label: p.label, url: p.url, models: [...p.models], voice: p.voice })
export const voiceChanged = (p: VoiceProviderView, draft: VoiceDraft | null): boolean => draft !== null && JSON.stringify(draft) !== JSON.stringify(voiceDraftOf(p))

const CUSTOM_OPTION = "__custom__"

interface Props {
  provider: VoiceProviderView
  current: VoiceDefault | null
  edited: VoiceDraft | null
  busy: boolean
  onEdit(draft: VoiceDraft | null): void
  onRefresh?(): void
  onSave(draft: VoiceDraft): Promise<boolean>
  onRotateKey(): void
  keySources?: ReadonlyArray<{ providerId: string; label: string }>
  onShareKey?(providerId: string): void
  onRemove(): void
}

/** A realtime voice provider, the same shape as a chat model provider. */
export function VoiceProviderPane({ provider: p, current, edited, busy, onEdit, onRefresh, onSave, onRotateKey, keySources = [], onShareKey, onRemove }: Props) {
  const [part, setPart] = useState<"models" | "connection">("models")
  const [manual, setManual] = useState("")
  const [asking, setAsking] = useState(false)
  const draft = edited ?? voiceDraftOf(p)
  const preset = VOICE_PRESETS[p.protocol]
  const edit = (patch: Partial<VoiceDraft>): void => onEdit({ ...draft, ...patch })
  const complete = draft.label.trim() !== "" && draft.url.trim() !== "" && draft.voice.trim() !== ""
  return (
    <>
      <div className="settings-pane-head">
        <div className="settings-item-text"><h3>{p.label}</h3><span className="settings-item-detail">{[hostOf(p.url), p.hasKey ? "" : "没有密钥"].filter(Boolean).join(" · ")}</span></div>
        <Segments<"models" | "connection"> label={`${p.label} 的设置`} value={part} onChange={setPart} options={[{ value: "models", label: "模型" }, { value: "connection", label: "声音和连接" }]} />
      </div>
      {part === "models" && <PagedTable noun="模型" label={`${p.label} 的模型`} ids={[...new Set([...p.models, ...preset.models, ...draft.models])]} columns={[{ name: "模型" }]} empty="还没有模型。" foot={
        <div className="settings-inline">
          <form className="settings-inline" onSubmit={(event) => { event.preventDefault(); edit({ models: withManualModel(draft.models, manual).models }); setManual("") }}>
            <input type="text" aria-label="语音模型 ID" value={manual} disabled={busy} placeholder={`填写模型 ID，比如 ${preset.models[0]}`} autoComplete="off" spellCheck={false} onChange={(event) => setManual(event.target.value)} />
            {manual.trim() !== "" && <button type="submit" disabled={busy}>添加</button>}
          </form>
          {onRefresh !== undefined && <button type="button" disabled={busy || !p.hasKey} onClick={onRefresh}>刷新模型</button>}
        </div>}>
        {(id) => {
          const kept = draft.models.includes(id)
          return <tr key={id} className={kept ? undefined : "is-off"}><th scope="row"><label>
            <input type="checkbox" checked={kept} disabled={busy || (kept && draft.models.length === 1)} onChange={() => edit({ models: kept ? draft.models.filter((model) => model !== id) : [...draft.models, id] })} />
            <span>{id}</span>{current?.id === p.id && current.model === id && <Pill tone="accent">默认</Pill>}
          </label></th></tr>
        }}
      </PagedTable>}
      {part === "connection" && <div className="settings-form">
        <VoiceField voice={draft.voice} voices={preset.voices} disabled={busy} onChange={(voice) => edit({ voice })} />
        <label className="field"><span>名称</span><input type="text" value={draft.label} disabled={busy} maxLength={80} onChange={(event) => edit({ label: event.target.value })} /></label>
        <label className="field"><span>接口地址</span><input type="text" value={draft.url} disabled={busy || p.from !== undefined} spellCheck={false} onChange={(event) => edit({ url: event.target.value })} /><span className="muted field-hint">{p.from === undefined ? `${preset.urlHint}换成别的服务器时，要重新输入密钥。` : `跟随“${p.from.label}”的地址。`}</span></label>
        <KeyLine configured={p.hasKey} shared={p.from?.label} sources={keySources} canManage busy={busy || edited !== null} onRotate={onRotateKey} onShare={onShareKey} />
        <div className="settings-actions is-start"><RemoveButton label="删除服务商" confirm="确认删除" asking={asking} busy={busy} onAsk={setAsking} onRemove={() => { setAsking(false); onRemove() }} /></div>
      </div>}
      {voiceChanged(p, edited) && <div className="settings-save">
        <span className="muted">有改动还没保存</span>
        <button type="button" disabled={busy} onClick={() => onEdit(null)}>放弃更改</button>
        <button type="button" className="primary" disabled={busy || !complete} onClick={() => { void onSave(draft).then((saved) => { if (saved) onEdit(null) }) }}>保存</button>
      </div>}
    </>
  )
}

/** A voice by its id: dropdown of known voices, plus a custom input option. */
export function VoiceField({ voice, voices, disabled, onChange }: { voice: string; voices: readonly string[]; disabled: boolean; onChange(voice: string): void }) {
  const [custom, setCustom] = useState(false)
  const showInput = custom || !voices.includes(voice)
  const selectValue = showInput ? CUSTOM_OPTION : voice
  return <label className="field"><span>声音</span>
    <select value={selectValue} disabled={disabled} onChange={(event) => {
      const next = event.target.value
      if (next === CUSTOM_OPTION) setCustom(true)
      else { setCustom(false); onChange(next) }
    }}>
      {voices.map((name) => <option key={name} value={name}>{name}</option>)}
      <option value={CUSTOM_OPTION}>自定义音色…</option>
    </select>
    {showInput && <input type="text" value={voice} disabled={disabled} maxLength={80} spellCheck={false} placeholder="音色名称" onChange={(event) => onChange(event.target.value)} />}
  </label>
}
