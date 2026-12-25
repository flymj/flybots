import { useState } from "react"
import type { ImagegenDefaultView, ImagegenProviderView, ImagegenQuality } from "../../shared/model.ts"
import { hostOf, withManualModel } from "../state/model-config.ts"
import { Pill, RemoveButton, SettingsFold } from "./SettingsKit.tsx"

export interface ImagegenDraft { label: string; baseUrl: string; models: string[]; defaultModel: string; size: string; quality: ImagegenQuality }
const draftOf = (p: ImagegenProviderView): ImagegenDraft => ({ label: p.label, baseUrl: p.baseUrl ?? "", models: [...p.models], defaultModel: p.defaultModel, size: p.defaults.size, quality: p.defaults.quality })

const SIZES = ["1024x1024", "16:9", "9:16", "4:3", "3:4", "2K", "auto"]
const QUALITIES: ReadonlyArray<[ImagegenQuality, string]> = [["auto", "自动"], ["fast", "快速"], ["standard", "标准"], ["high", "高"]]

interface Props {
  provider: ImagegenProviderView
  current: ImagegenDefaultView | null
  canManage: boolean
  open: boolean
  busy: boolean
  onToggle(): void
  onDefault(model: string): void
  onSave(draft: ImagegenDraft): Promise<boolean>
  onRotateKey(): void
  onRemove(): void
}

/** An image provider, the same shape as a chat model provider. */
export function ImagegenProviderRow({ provider: p, current, canManage, open, busy, onToggle, onDefault, onSave, onRotateKey, onRemove }: Props) {
  const [edited, setEdited] = useState<ImagegenDraft | null>(null)
  const [manual, setManual] = useState("")
  const [asking, setAsking] = useState(false)
  const draft = edited ?? draftOf(p)
  const changed = edited !== null && JSON.stringify(edited) !== JSON.stringify(draftOf(p))
  const edit = (patch: Partial<ImagegenDraft>): void => setEdited({ ...draft, ...patch })
  const isDefault = (model: string): boolean => current?.providerId === p.providerId && current.model === model
  const locked = busy || !canManage
  return (
    <SettingsFold open={open} onToggle={onToggle}
      title={<>{p.label}{current?.providerId === p.providerId && <Pill tone="accent">默认</Pill>}{changed && <Pill tone="warn">未保存</Pill>}</>}
      detail={[`${p.models.length} 个模型`, hostOf(p.baseUrl), p.apiKeyConfigured ? "" : "没有密钥"].filter(Boolean).join(" · ")}>
      <div>
        <h3>模型</h3>
        <div className="settings-rows">
          {[...new Set([...p.models, ...draft.models])].map((id) => {
            const kept = draft.models.includes(id)
            return <div className="model-line" key={id}>
              <label><input type="checkbox" checked={kept} disabled={locked || (kept && draft.models.length === 1)} onChange={() => {
                const models = kept ? draft.models.filter((model) => model !== id) : [...draft.models, id]
                edit({ models, defaultModel: models.includes(draft.defaultModel) ? draft.defaultModel : models[0]! })
              }} /><span>{id}</span></label>
              {isDefault(id) ? <Pill tone="accent">默认</Pill> : canManage && kept && p.models.includes(id) && <button type="button" disabled={busy} aria-label={`把 ${id} 设为默认`} onClick={() => onDefault(id)}>设为默认</button>}
            </div>
          })}
          {canManage && <form className="model-line settings-inline" onSubmit={(event) => { event.preventDefault(); edit(withManualModel(draft.models, manual)); setManual("") }}>
            <input type="text" aria-label="生图模型 ID" value={manual} disabled={busy} placeholder="填写模型 ID，比如 gpt-image-1" autoComplete="off" spellCheck={false} onChange={(event) => setManual(event.target.value)} />
            <button type="submit" disabled={busy || manual.trim() === ""}>添加</button>
          </form>}
        </div>
      </div>
      <div className="settings-form">
        <h3>图片和连接</h3>
        <label className="field"><span>默认尺寸</span><select value={draft.size} disabled={locked} onChange={(event) => edit({ size: event.target.value })}>{[...new Set([draft.size, ...SIZES])].map((size) => <option key={size} value={size}>{size === "auto" ? "自动" : size}</option>)}</select></label>
        <label className="field"><span>默认画质</span><select value={draft.quality} disabled={locked} onChange={(event) => edit({ quality: event.target.value as ImagegenQuality })}>{QUALITIES.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</select></label>
        <label className="field"><span>名称</span><input type="text" value={draft.label} disabled={locked} onChange={(event) => edit({ label: event.target.value })} /></label>
        <label className="field"><span>接口地址</span><input type="text" value={draft.baseUrl} disabled={locked} spellCheck={false} onChange={(event) => edit({ baseUrl: event.target.value })} /></label>
        <div className="settings-foot"><span>API 密钥 <span className="muted">{p.apiKeyConfigured ? "已保存" : "还没有"}</span></span>{canManage && <button type="button" disabled={busy} onClick={onRotateKey}>{p.apiKeyConfigured ? "更换密钥…" : "填写密钥…"}</button>}</div>
      </div>
      {canManage && <div className="settings-foot">
        <span className="settings-actions"><RemoveButton label="删除服务商" confirm="确认删除" asking={asking} busy={busy} onAsk={setAsking} onRemove={() => { setAsking(false); onRemove() }} /></span>
        <span className="settings-actions">
          {changed && <button type="button" disabled={busy} onClick={() => setEdited(null)}>放弃更改</button>}
          <button type="button" className="primary" disabled={busy || !changed} onClick={() => { void onSave(draft).then((saved) => { if (saved) setEdited(null) }) }}>保存</button>
        </span>
      </div>}
    </SettingsFold>
  )
}
