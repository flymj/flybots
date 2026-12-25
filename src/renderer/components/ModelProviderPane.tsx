import { useState } from "react"
import type { ModelChoiceView, ProviderDiscoveryOutcome, ProviderView } from "../../shared/model.ts"
import { CONTEXT_WINDOW_PRESETS, contextWindowSourceTitle, draftOf, formatContextWindow, hostOf, INPUTS, inputsLabel, inputsOf, inputsPatch, isChanged, modelOf, withCapability, withManualModel, type ModelInputs, type ProviderDraft } from "../state/model-config.ts"
import { ReasoningCell } from "./ModelTable.tsx"
import { PagedTable } from "./PagedTable.tsx"
import { Pill, RemoveButton, Segments } from "./SettingsKit.tsx"

const FORMATS: ReadonlyArray<[ProviderView["apiFormat"], string]> = [["openai", "OpenAI Chat"], ["openai-responses", "OpenAI Responses"], ["anthropic", "Anthropic"]]
const COLUMNS = [{ name: "模型" }, { name: "思考深度" }, { name: "上下文" }, { name: "多模态" }]

interface Props {
  provider: ProviderView
  /** The engine's whole list: names, windows and which one is the default. */
  models: readonly ModelChoiceView[]
  /** Not saved yet; null when nothing was touched. The page keeps it, so a look at another provider loses nothing. */
  edited: ProviderDraft | null
  busy: boolean
  onEdit(draft: ProviderDraft | null): void
  /** Asks the provider which models it has; null when it could not be asked (the page says why). */
  onDiscover(): Promise<ProviderDiscoveryOutcome | null>
  onSave(draft: ProviderDraft): Promise<boolean>
  onRotateKey(): void
  onRemove(): void
}

/** The right side of the models page for one provider: a table of its models, or how it is reached. Saved together. */
export function ModelProviderPane({ provider: p, models, edited, busy, onEdit, onDiscover, onSave, onRotateKey, onRemove }: Props) {
  const [part, setPart] = useState<"models" | "connection">("models")
  const [discovered, setDiscovered] = useState<ProviderDiscoveryOutcome | null>(null)
  const [manual, setManual] = useState("")
  const [asking, setAsking] = useState(false)
  const draft = edited ?? draftOf(p)
  const changed = edited !== null && isChanged(p, edited)
  const edit = (patch: Partial<ProviderDraft>): void => onEdit({ ...draft, ...patch })
  const found = discovered?.status === "listed" ? discovered : null
  // Saved ones first, in their order; what was found or typed after them. An unchecked model stays in sight.
  const candidates = [...new Set([...p.models, ...draft.models, ...(found?.models ?? [])])]

  return (
    <>
      <div className="settings-pane-head">
        <div className="settings-item-text"><h3>{p.label}</h3><span className="settings-item-detail">{[hostOf(p.baseUrl), p.apiKeyConfigured ? "" : "没有密钥"].filter(Boolean).join(" · ")}</span></div>
        <Segments<"models" | "connection"> label={`${p.label} 的设置`} value={part} onChange={setPart} options={[{ value: "models", label: "模型" }, { value: "connection", label: "连接" }]} />
      </div>

      {part === "models" && <>
        {discovered !== null && discovered.status !== "listed" && <p className="note warn" role="status">{discovered.message}</p>}
        <PagedTable noun="模型" label={`${p.label} 的模型`} ids={candidates} columns={COLUMNS} empty="还没有模型。获取模型列表，或在下面填写模型 ID。" foot={
          <form className="settings-inline" onSubmit={(event) => { event.preventDefault(); edit({ models: withManualModel(draft.models, manual).models }); setManual("") }}>
            <button type="button" disabled={busy} onClick={() => { void onDiscover().then((outcome) => { if (outcome !== null) setDiscovered(outcome) }) }}>{busy ? "请稍等…" : "获取模型列表"}</button>
            <input type="text" aria-label="模型 ID" value={manual} disabled={busy} placeholder="或填写模型 ID" autoComplete="off" spellCheck={false} onChange={(event) => setManual(event.target.value)} />
            {manual.trim() !== "" && <button type="submit" disabled={busy}>添加</button>}
          </form>}>
          {(id) => {
            const known = p.models.includes(id) ? modelOf(models, p.providerId, id) : undefined
            const kept = draft.models.includes(id)
            const cap = draft.capabilities[id] ?? {}
            const autoWindow = found?.contextWindows?.[id] ?? (known?.contextWindowSource === "explicit" ? undefined : known?.contextWindow)
            const declared = cap.imageInput !== undefined || cap.pdfInput !== undefined
            // What the engine says is its own finding only while nothing was set by hand.
            const autoInputs = known?.capabilities === undefined || known.capabilities.source === "user" ? undefined : known.capabilities
            const inputs = inputsOf({ ...known?.capabilities, ...cap })
            return <tr key={id} className={kept ? undefined : "is-off"}>
              <th scope="row"><label>
                <input type="checkbox" checked={kept} disabled={busy} onChange={(event) => edit({ models: event.target.checked ? [...draft.models, id] : draft.models.filter((model) => model !== id) })} />
                <span>{id}</span>{known?.isDefault === true && <Pill tone="accent">默认</Pill>}
              </label></th>
              <ReasoningCell model={known} />
              <td><select aria-label={`${id} 的上下文`} value={cap.contextWindow ?? ""} disabled={busy || !kept} data-set={cap.contextWindow === undefined ? undefined : ""}
                title={known?.contextWindow === undefined || cap.contextWindow !== undefined ? undefined : contextWindowSourceTitle(known.contextWindow, known.contextWindowSource)}
                onChange={(event) => edit({ capabilities: withCapability(draft.capabilities, id, { contextWindow: event.target.value === "" ? undefined : Number(event.target.value) }) })}>
                <option value="">{autoWindow === undefined ? "自动" : formatContextWindow(autoWindow)}</option>
                <optgroup label="改成">
                  {[...new Set<number>([...CONTEXT_WINDOW_PRESETS, ...(cap.contextWindow === undefined ? [] : [cap.contextWindow])])].sort((a, b) => a - b)
                    .map((value) => <option key={value} value={value}>{formatContextWindow(value)}</option>)}
                </optgroup>
              </select></td>
              <td><select aria-label={`${id} 的多模态`} value={declared ? inputs : ""} disabled={busy || !kept} data-set={declared ? "" : undefined}
                onChange={(event) => edit({ capabilities: withCapability(draft.capabilities, id, inputsPatch(event.target.value as ModelInputs | "")) })}>
                <option value="">{autoInputs === undefined ? "自动" : inputsLabel(autoInputs)}</option>
                <optgroup label="改成">{INPUTS.map(([value, name]) => <option key={value} value={value}>{name}</option>)}</optgroup>
              </select></td>
            </tr>
          }}
        </PagedTable>
      </>}

      {part === "connection" && <div className="settings-form">
        <label className="field"><span>名称</span><input type="text" value={draft.label} disabled={busy} onChange={(event) => edit({ label: event.target.value })} /></label>
        <label className="field"><span>接口地址</span><input type="text" value={draft.baseUrl} disabled={busy} spellCheck={false} onChange={(event) => edit({ baseUrl: event.target.value })} /></label>
        <label className="field"><span>接口格式</span>
          <select value={draft.apiFormat} disabled={busy} onChange={(event) => edit({ apiFormat: event.target.value as ProviderView["apiFormat"] })}>
            {FORMATS.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
          </select>
        </label>
        <div className="settings-foot"><span>API 密钥 <span className="muted">{p.apiKeyConfigured ? "已保存" : "还没有"}</span></span><button type="button" disabled={busy} onClick={onRotateKey}>{p.apiKeyConfigured ? "更换密钥…" : "填写密钥…"}</button></div>
        <div className="settings-actions is-start"><RemoveButton label="删除服务商" confirm="确认删除" asking={asking} busy={busy} onAsk={setAsking} onRemove={() => { setAsking(false); onRemove() }} /></div>
      </div>}

      {changed && <div className="settings-save">
        <span className={draft.models.length === 0 ? "note warn" : "muted"}>{draft.models.length === 0 ? "至少留一个模型才能保存。" : "有改动还没保存"}</span>
        <button type="button" disabled={busy} onClick={() => onEdit(null)}>放弃更改</button>
        <button type="button" className="primary" disabled={busy || draft.models.length === 0 || draft.baseUrl.trim() === ""} onClick={() => { void onSave(draft).then((saved) => { if (saved) onEdit(null) }) }}>保存</button>
      </div>}
    </>
  )
}
