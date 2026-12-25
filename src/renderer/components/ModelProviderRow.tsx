import { useState } from "react"
import type { ModelChoiceView, ProviderDiscoveryOutcome, ProviderView } from "../../shared/model.ts"
import { CONTEXT_WINDOW_PRESETS, contextWindowSourceTitle, draftOf, formatContextWindow, hostOf, isChanged, modelOf, withCapability, withManualModel, type ProviderDraft } from "../state/model-config.ts"
import { Pill, RemoveButton, SettingsFold } from "./SettingsKit.tsx"

const MANY_MODELS = 12
const FORMATS: ReadonlyArray<[ProviderView["apiFormat"], string]> = [["openai", "OpenAI Chat"], ["openai-responses", "OpenAI Responses"], ["anthropic", "Anthropic"]]

interface Props {
  provider: ProviderView
  /** The engine's whole list: names, windows and which one is the default. */
  models: readonly ModelChoiceView[]
  open: boolean
  busy: boolean
  /** A default is being set. */
  settingDefault: string | null
  onToggle(): void
  onDefault(modelId: string): void
  /** Asks the provider which models it has; null when it could not be asked (the page says why). */
  onDiscover(): Promise<ProviderDiscoveryOutcome | null>
  onSave(draft: ProviderDraft): Promise<boolean>
  onRotateKey(): void
  onRemove(): void
}

/** One provider: its line, and under it the models it gives and how it is reached. Nothing about it is anywhere else on the page. */
export function ModelProviderRow({ provider: p, models, open, busy, settingDefault, onToggle, onDefault, onDiscover, onSave, onRotateKey, onRemove }: Props) {
  // Kept while the row is closed, so a look at another provider loses nothing.
  const [edited, setEdited] = useState<ProviderDraft | null>(null)
  const [discovered, setDiscovered] = useState<ProviderDiscoveryOutcome | null>(null)
  const [manual, setManual] = useState("")
  const [filter, setFilter] = useState("")
  const [params, setParams] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const draft = edited ?? draftOf(p)
  const changed = edited !== null && isChanged(p, edited)
  const edit = (patch: Partial<ProviderDraft>): void => setEdited({ ...draft, ...patch })
  const found = discovered?.status === "listed" ? discovered : null
  // Saved ones first, in their order; what was found or typed after them. An unchecked model stays in sight.
  const candidates = [...new Set([...p.models, ...draft.models, ...(found?.models ?? [])])]
  const shown = candidates.filter((id) => id.toLowerCase().includes(filter.trim().toLowerCase()))
  const hasDefault = p.models.some((id) => modelOf(models, p.providerId, id)?.isDefault === true)

  return (
    <SettingsFold open={open} onToggle={onToggle}
      title={<>{p.label}{hasDefault && <Pill tone="accent">默认</Pill>}{changed && <Pill tone="warn">未保存</Pill>}</>}
      detail={[`${p.models.length} 个模型`, hostOf(p.baseUrl), p.apiKeyConfigured ? "" : "没有密钥"].filter(Boolean).join(" · ")}>
      <div>
        <h3>模型
          <button type="button" disabled={busy} onClick={() => { void onDiscover().then((outcome) => { if (outcome !== null) setDiscovered(outcome) }) }}>{busy ? "请稍等…" : "获取模型列表"}</button>
        </h3>
        {candidates.length > MANY_MODELS && <input className="model-filter" type="search" aria-label="筛选模型" placeholder={`在 ${candidates.length} 个模型里查找`} value={filter} onChange={(event) => setFilter(event.target.value)} />}
        {discovered !== null && discovered.status !== "listed" && <p className="note warn" role="status">{discovered.message}</p>}
        <div className={`settings-rows${shown.length > MANY_MODELS ? " settings-scroll" : ""}`}>
          {shown.length === 0 && <p className="settings-note">{candidates.length === 0 ? "还没有模型。获取模型列表，或在下面填写模型 ID。" : "没有匹配的模型。"}</p>}
          {shown.map((id) => {
            const known = p.models.includes(id) ? modelOf(models, p.providerId, id) : undefined
            const kept = draft.models.includes(id)
            const cap = draft.capabilities[id] ?? {}
            const autoWindow = found?.contextWindows?.[id] ?? (known?.contextWindowSource === "explicit" ? undefined : known?.contextWindow)
            const tokens = cap.contextWindow ?? autoWindow
            const facts = [tokens === undefined ? "" : `上下文 ${formatContextWindow(tokens)}`, (cap.imageInput ?? known?.capabilities?.imageInput) === true ? "看图" : "", (cap.pdfInput ?? known?.capabilities?.pdfInput) === true ? "读 PDF" : ""].filter(Boolean).join(" · ")
            return (
              <div key={id} data-model={id}>
                <div className="model-line">
                  <label>
                    <input type="checkbox" checked={kept} disabled={busy} onChange={(event) => edit({ models: event.target.checked ? [...draft.models, id] : draft.models.filter((model) => model !== id) })} />
                    <span>{id}{facts !== "" && <small title={known?.contextWindow === undefined || cap.contextWindow !== undefined ? undefined : contextWindowSourceTitle(known.contextWindow, known.contextWindowSource)}>{facts}</small>}</span>
                  </label>
                  {kept && <button type="button" className="is-plain" aria-expanded={params === id} aria-label={`${id} 的参数`} onClick={() => setParams(params === id ? null : id)}>参数</button>}
                  {known?.isDefault === true ? <Pill tone="accent">默认</Pill>
                    : kept && known !== undefined && <button type="button" disabled={busy || settingDefault !== null} aria-label={`把 ${id} 设为默认`} onClick={() => onDefault(known.id)}>{settingDefault === known.id ? "请稍等…" : "设为默认"}</button>}
                </div>
                {kept && params === id && <div className="model-params">
                  <label>上下文窗口
                    <select aria-label={`${id} 的上下文窗口`} value={cap.contextWindow ?? ""} disabled={busy} onChange={(event) => edit({ capabilities: withCapability(draft.capabilities, id, { contextWindow: event.target.value === "" ? undefined : Number(event.target.value) }) })}>
                      <option value="">{autoWindow === undefined ? "自动" : `自动（${formatContextWindow(autoWindow)}）`}</option>
                      {[...new Set<number>([...CONTEXT_WINDOW_PRESETS, ...(cap.contextWindow === undefined ? [] : [cap.contextWindow]), ...(autoWindow === undefined ? [] : [autoWindow])])].sort((a, b) => a - b)
                        .map((value) => <option key={value} value={value}>{formatContextWindow(value)}</option>)}
                    </select>
                  </label>
                  {([["imageInput", "看图片"], ["pdfInput", "读 PDF"]] as const).map(([field, name]) => <label key={field}>{name}
                    <select aria-label={`${id} ${name}`} value={cap[field] === undefined ? "" : cap[field] ? "on" : "off"} disabled={busy}
                      onChange={(event) => edit({ capabilities: withCapability(draft.capabilities, id, { [field]: event.target.value === "" ? undefined : event.target.value === "on" }) })}>
                      <option value="">自动</option><option value="on">支持</option><option value="off">不支持</option>
                    </select>
                  </label>)}
                </div>}
              </div>
            )
          })}
          <form className="model-line settings-inline" onSubmit={(event) => { event.preventDefault(); edit(withManualModel(draft.models, manual)); setManual("") }}>
            <input type="text" aria-label="模型 ID" value={manual} disabled={busy} placeholder="列表里没有时，填写模型 ID" autoComplete="off" spellCheck={false} onChange={(event) => setManual(event.target.value)} />
            <button type="submit" disabled={busy || manual.trim() === ""}>添加</button>
          </form>
        </div>
      </div>

      <div className="settings-form">
        <h3>连接</h3>
        <label className="field"><span>名称</span><input type="text" value={draft.label} disabled={busy} onChange={(event) => edit({ label: event.target.value })} /></label>
        <label className="field"><span>接口地址</span><input type="text" value={draft.baseUrl} disabled={busy} spellCheck={false} onChange={(event) => edit({ baseUrl: event.target.value })} /></label>
        <label className="field"><span>接口格式</span>
          <select value={draft.apiFormat} disabled={busy} onChange={(event) => edit({ apiFormat: event.target.value as ProviderView["apiFormat"] })}>
            {FORMATS.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
        </label>
        <div className="settings-foot"><span>API 密钥 <span className="muted">{p.apiKeyConfigured ? "已保存" : "还没有"}</span></span><button type="button" disabled={busy} onClick={onRotateKey}>{p.apiKeyConfigured ? "更换密钥…" : "填写密钥…"}</button></div>
      </div>

      <div className="settings-foot">
        <span className="settings-actions"><RemoveButton label="删除服务商" confirm="确认删除" asking={asking} busy={busy} onAsk={setAsking} onRemove={() => { setAsking(false); onRemove() }} /></span>
        <span className="settings-actions">
          {changed && <button type="button" disabled={busy} onClick={() => setEdited(null)}>放弃更改</button>}
          <button type="button" className="primary" disabled={busy || !changed || draft.models.length === 0 || draft.baseUrl.trim() === ""} onClick={() => { void onSave(draft).then((saved) => { if (saved) setEdited(null) }) }}>保存</button>
        </span>
      </div>
      {draft.models.length === 0 && <p className="note warn">至少留一个模型才能保存。不再使用它时，可以删除服务商。</p>}
    </SettingsFold>
  )
}
