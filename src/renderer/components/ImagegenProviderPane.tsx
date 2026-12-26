import { useState } from "react"
import type { ImagegenDefaultView, ImagegenProviderView, ImagegenQuality } from "../../shared/model.ts"
import { hostOf, withManualModel } from "../state/model-config.ts"
import { PagedTable } from "./PagedTable.tsx"
import { KeyLine } from "./KeyLine.tsx"
import { Pill, RemoveButton, Segments } from "./SettingsKit.tsx"

export interface ImagegenDraft { label: string; baseUrl: string; models: string[]; defaultModel: string; size: string; quality: ImagegenQuality }
export const imagegenDraftOf = (p: ImagegenProviderView): ImagegenDraft => ({ label: p.label, baseUrl: p.baseUrl ?? "", models: [...p.models], defaultModel: p.defaultModel, size: p.defaults.size, quality: p.defaults.quality })
export const imagegenChanged = (p: ImagegenProviderView, draft: ImagegenDraft | null): boolean => draft !== null && JSON.stringify(draft) !== JSON.stringify(imagegenDraftOf(p))

const SIZES = ["1024x1024", "16:9", "9:16", "4:3", "3:4", "2K", "auto"]
const QUALITIES: ReadonlyArray<[ImagegenQuality, string]> = [["auto", "自动"], ["fast", "快速"], ["standard", "标准"], ["high", "高"]]

interface Props {
  provider: ImagegenProviderView
  current: ImagegenDefaultView | null
  canManage: boolean
  edited: ImagegenDraft | null
  busy: boolean
  onEdit(draft: ImagegenDraft | null): void
  onSave(draft: ImagegenDraft): Promise<boolean>
  onRotateKey(): void
  /** The chat provider whose key it uses, and those on the same server whose key it could use. */
  keyLabel?: string | undefined
  keySources?: ReadonlyArray<{ providerId: string; label: string }>
  onShareKey?(providerId: string): void
  onRemove(): void
}

/** An image provider, the same shape as a chat model provider. */
export function ImagegenProviderPane({ provider: p, current, canManage, edited, busy, onEdit, onSave, onRotateKey, keyLabel, keySources = [], onShareKey, onRemove }: Props) {
  const [part, setPart] = useState<"models" | "connection">("models")
  const [manual, setManual] = useState("")
  const [asking, setAsking] = useState(false)
  const draft = edited ?? imagegenDraftOf(p)
  const edit = (patch: Partial<ImagegenDraft>): void => onEdit({ ...draft, ...patch })
  const locked = busy || !canManage
  return (
    <>
      <div className="settings-pane-head">
        <div className="settings-item-text"><h3>{p.label}</h3><span className="settings-item-detail">{[hostOf(p.baseUrl), p.apiKeyConfigured ? "" : "没有密钥"].filter(Boolean).join(" · ")}</span></div>
        <Segments<"models" | "connection"> label={`${p.label} 的设置`} value={part} onChange={setPart} options={[{ value: "models", label: "模型" }, { value: "connection", label: "图片和连接" }]} />
      </div>
      {part === "models" && <PagedTable noun="模型" label={`${p.label} 的模型`} ids={[...new Set([...p.models, ...draft.models])]} columns={[{ name: "模型" }]} empty="还没有模型。" foot={canManage
        ? <form className="settings-inline" onSubmit={(event) => { event.preventDefault(); edit({ models: withManualModel(draft.models, manual).models }); setManual("") }}>
            <input type="text" aria-label="生图模型 ID" value={manual} disabled={busy} placeholder="填写模型 ID，比如 gpt-image-1" autoComplete="off" spellCheck={false} onChange={(event) => setManual(event.target.value)} />
            {manual.trim() !== "" && <button type="submit" disabled={busy}>添加</button>}
          </form>
        : undefined}>
        {(id) => {
          const kept = draft.models.includes(id)
          return <tr key={id} className={kept ? undefined : "is-off"}><th scope="row"><label>
            <input type="checkbox" checked={kept} disabled={locked || (kept && draft.models.length === 1)} onChange={() => {
              const models = kept ? draft.models.filter((model) => model !== id) : [...draft.models, id]
              edit({ models, defaultModel: models.includes(draft.defaultModel) ? draft.defaultModel : models[0]! })
            }} /><span>{id}</span>{current?.providerId === p.providerId && current.model === id && <Pill tone="accent">默认</Pill>}
          </label></th></tr>
        }}
      </PagedTable>}
      {part === "connection" && <div className="settings-form">
        <label className="field"><span>默认尺寸</span><select value={draft.size} disabled={locked} onChange={(event) => edit({ size: event.target.value })}>{[...new Set([draft.size, ...SIZES])].map((size) => <option key={size} value={size}>{size === "auto" ? "自动" : size}</option>)}</select></label>
        <label className="field"><span>默认画质</span><select value={draft.quality} disabled={locked} onChange={(event) => edit({ quality: event.target.value as ImagegenQuality })}>{QUALITIES.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
        <label className="field"><span>名称</span><input type="text" value={draft.label} disabled={locked} onChange={(event) => edit({ label: event.target.value })} /></label>
        <label className="field"><span>接口地址</span><input type="text" value={draft.baseUrl} disabled={locked || p.keyProviderId !== undefined} spellCheck={false} onChange={(event) => edit({ baseUrl: event.target.value })} /></label>
        <KeyLine configured={p.apiKeyConfigured} shared={p.keyProviderId === undefined ? undefined : keyLabel ?? p.keyProviderId} sources={keySources} canManage={canManage} busy={busy || edited !== null} onRotate={onRotateKey} onShare={onShareKey} />
        {canManage && <div className="settings-actions is-start"><RemoveButton label="删除服务商" confirm="确认删除" asking={asking} busy={busy} onAsk={setAsking} onRemove={() => { setAsking(false); onRemove() }} /></div>}
      </div>}
      {imagegenChanged(p, edited) && <div className="settings-save">
        <span className="muted">有改动还没保存</span>
        <button type="button" disabled={busy} onClick={() => onEdit(null)}>放弃更改</button>
        <button type="button" className="primary" disabled={busy} onClick={() => { void onSave(draft).then((saved) => { if (saved) onEdit(null) }) }}>保存</button>
      </div>}
    </>
  )
}
