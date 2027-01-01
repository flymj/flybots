import { useEffect, useId, useState } from "react"
import type { useAddModel } from "../hooks/use-add-model.ts"
import { canAdd, DONE_TEXT, listEntries, SECURE_HINT, type AddModelDialog as Dialog } from "../state/add-model.ts"
import { Modal } from "./BundleDialogs.tsx"
import { MODEL_PRESETS } from "../state/model-presets.ts"
import type { ModelFieldSpec, ProviderDiscoveryOutcome } from "../../shared/model.ts"

/** The arguments this app knows, in the order a person fills them in. One it does not know is shown with the server's own words. */
const KNOWN: Readonly<Record<string, { label: string; hint?: string; placeholder?: string }>> = {
  label: { label: "名称", placeholder: "例如 OpenAI" },
  providerId: { label: "编号", hint: "英文字母、数字和 . _ -，添加后不能改。", placeholder: "例如 openai" },
  baseUrl: { label: "接口地址", placeholder: "https://api.openai.com/v1" },
  apiFormat: { label: "接口格式" },
  models: { label: "模型", hint: "每行一个，也可以先从接口获取再勾选。" },
}
const CHOICES: Readonly<Record<string, string>> = { openai: "OpenAI Chat", "openai-responses": "OpenAI Responses", anthropic: "Anthropic" }
const MOST_MODELS = 32
const order = Object.keys(KNOWN)
const rank = (field: ModelFieldSpec): number => order.includes(field.name) ? order.indexOf(field.name) : order.length

function Field({ field, value, disabled, onChange }: { field: ModelFieldSpec; value: string; disabled: boolean; onChange(value: string): void }) {
  const known = KNOWN[field.name]
  const label = <span>{known?.label ?? field.label}{field.required || known !== undefined ? "" : "（可以不填）"}</span>
  const words = known === undefined ? field.description : known.hint ?? ""
  const hint = words === "" ? null : <span className="muted field-hint">{words}</span>
  if (field.kind === "choice") {
    return (
      <label className="field">{label}
        <select value={value} disabled={disabled} onChange={(event) => onChange(event.target.value)}>
          {(field.required ? [] : [""]).concat(field.choices ?? []).map((choice) => <option key={choice} value={choice}>{choice === "" ? "默认" : field.name === "apiFormat" ? CHOICES[choice] ?? choice : choice}</option>)}
        </select>
        {hint}
      </label>
    )
  }
  if (field.kind === "list") {
    return <label className="field">{label}<textarea rows={3} value={value} disabled={disabled} spellCheck={false} onChange={(event) => onChange(event.target.value)} />{hint}</label>
  }
  return <label className="field">{label}<input type="text" name={field.name} autoComplete="off" spellCheck={false} placeholder={known?.placeholder} value={value} disabled={disabled} maxLength={field.maxLength === undefined ? undefined : field.maxLength + 20} onChange={(event) => onChange(event.target.value)} />{hint}</label>
}

/** Add a provider with its models: the non-secret arguments here, the key in the secure-input window the main process opens next. */
export function AddModelDialogView({ state }: { state: ReturnType<typeof useAddModel> }) {
  const { dialog, dispatch } = state
  const [discovering, setDiscovering] = useState(false)
  const [discovery, setDiscovery] = useState<ProviderDiscoveryOutcome | null>(null)
  const [discoverError, setDiscoverError] = useState<string | null>(null)
  const [discoveryKey, setDiscoveryKey] = useState("")
  const [showDiscoveryKey, setShowDiscoveryKey] = useState(false)
  const discoveryKeyId = useId()

  useEffect(() => {
    setDiscovering(false)
    setDiscovery(null)
    setDiscoverError(null)
    setDiscoveryKey("")
    setShowDiscoveryKey(false)
  }, [dialog?.botId, dialog?.preset, dialog?.provider, dialog?.values.baseUrl, dialog?.values.apiFormat, dialog === null])

  if (dialog === null) return null
  const d: Dialog = dialog
  const tOne = d.preset === "t-one"
  const working = d.phase === "creating" || d.phase === "awaiting_key"
  const baseUrl = (d.values.baseUrl ?? "").trim()
  const apiFormat = (d.values.apiFormat ?? "").trim() || undefined
  const selected = listEntries(d.values.models ?? "")
  const setModels = (models: readonly string[]): void => dispatch({ type: "edit", name: "models", value: models.join("\n") })
  const listed = discovery?.status === "listed" ? discovery.models : null
  const fields = [...d.fields].sort((a, b) => rank(a) - rank(b))

  const discover = async (): Promise<void> => {
    if (baseUrl === "" || discovering) return
    setDiscovering(true); setDiscoverError(null); setDiscovery(null)
    const key = discoveryKey.trim()
    const r = await window.flybots.discoverProviderModels(baseUrl, apiFormat, key === "" ? undefined : key)
    setDiscovering(false)
    if (!r.ok) { setDiscoverError(r.error.message); return }
    setDiscovery(r.value)
    if (r.value.status === "listed" && r.value.models.length > 0 && selected.length === 0) setModels(r.value.models.slice(0, MOST_MODELS))
  }

  return (
    <Modal title={tOne ? "连接 T-One" : "添加服务商"} busy={working} onClose={state.close}>
      {d.phase === "loading" && <p role="status">正在读取需要填写的内容…</p>}
      {d.phase === "unsupported" && <p className="note warn" role="alert">{d.notice}</p>}
      {d.phase === "done" && <>
        <p role="status">{DONE_TEXT}</p>
        {d.model !== null && d.model.restart !== "not_needed" && <p className="muted">{d.model.message}</p>}
      </>}
      {(d.phase === "form" || working) && <div className="settings-form">
        <p className="muted">{tOne ? "会读取你的 T-One 密钥能用的模型，并把第一个对话模型设为默认。" : `添加后，所有 Agent 都能用它的模型。${SECURE_HINT}`}</p>
        {!tOne && fields.some(field => field.name === "baseUrl") && <label className="field">
          <span>服务商预设</span>
          <select disabled={working || discovering} value={d.provider ?? ""} onChange={event => dispatch({ type: "provider", id: event.target.value })}>
            <option value="">自定义</option>
            {MODEL_PRESETS.map(p => <option key={p.providerId} value={p.providerId}>{p.label}</option>)}
          </select>
          <span className="muted field-hint">切换预设会替换下方连接信息和模型。可按账号权限修改模型 ID。</span>
        </label>}
        {fields.map((field) => field.name === "models" && listed !== null
          ? <ModelPicker key={field.name} listed={listed} selected={selected} disabled={d.phase !== "form"} onChange={setModels} onType={() => setDiscovery(null)} />
          : <Field key={field.name} field={field} value={d.values[field.name] ?? ""} disabled={d.phase !== "form"} onChange={(value) => dispatch({ type: "edit", name: field.name, value })} />)}
        {!tOne && d.phase === "form" && listed === null && d.fields.some((field) => field.name === "baseUrl") && <div className="field">
          <label htmlFor={discoveryKeyId}>从接口获取模型</label>
          <div className="settings-inline">
            <input id={discoveryKeyId} type={showDiscoveryKey ? "text" : "password"} className={showDiscoveryKey ? "secret-text" : undefined} value={discoveryKey} disabled={discovering} placeholder="API 密钥，接口不需要时留空" autoComplete="off" spellCheck={false} onChange={(e) => setDiscoveryKey(e.target.value)} />
            <button type="button" className="quiet" disabled={discovering} aria-pressed={showDiscoveryKey} aria-label={showDiscoveryKey ? "隐藏密钥" : "显示密钥"} onClick={() => setShowDiscoveryKey((v) => !v)}>{showDiscoveryKey ? "隐藏" : "显示"}</button>
            <button type="button" disabled={discovering || baseUrl === ""} onClick={() => { void discover() }}>{discovering ? "正在获取…" : "获取模型"}</button>
          </div>
          <span className="muted field-hint">这里的密钥只用来读取模型列表，不会保存。</span>
        </div>}
        {discoverError !== null && <p className="note warn" role="alert">{discoverError}</p>}
        {discovery !== null && discovery.status !== "listed" && <p className={`note ${discovery.status === "unreachable" ? "warn" : ""}`} role="status">{discovery.message}</p>}
        {d.serverError !== null && <p className="note warn" role="alert">{d.serverError}</p>}
        {d.notice !== null && <p className="note warn" role="alert">{d.notice}</p>}
        {d.phase === "creating" && <p role="status">正在准备…</p>}
        {d.phase === "awaiting_key" && <p role="status">请在弹出的安全窗口里输入密钥，完成后这里会继续。</p>}
      </div>}
      <div className="settings-modal-foot">
        {d.phase === "done" || d.phase === "unsupported" ? <button className="primary" onClick={state.close}>关闭</button> : <button disabled={d.phase === "creating"} onClick={state.close}>{d.phase === "awaiting_key" ? "先关闭，稍后再输入" : "取消"}</button>}
        {d.phase === "form" && <button className="primary" disabled={!canAdd(d)} onClick={() => { void state.submit() }}>下一步：输入密钥…</button>}
      </div>
    </Modal>
  )
}

/** The models the endpoint reported, and those already typed that it did not. */
function ModelPicker({ listed, selected, disabled, onChange, onType }: { listed: readonly string[]; selected: readonly string[]; disabled: boolean; onChange(models: readonly string[]): void; onType(): void }) {
  const chosen = new Set(selected)
  const all = [...new Set([...listed, ...selected])]
  return (
    <section className="field" aria-label="选择模型">
      <div className="settings-foot"><span>模型（已选 {chosen.size}，最多 {MOST_MODELS}）</span>
        <div className="settings-actions">
          <button type="button" className="quiet" disabled={disabled} onClick={() => onChange(chosen.size === 0 ? all.slice(0, MOST_MODELS) : [])}>{chosen.size === 0 ? "全选" : "清空"}</button>
          <button type="button" className="quiet" disabled={disabled} onClick={onType}>自己填写</button>
        </div>
      </div>
      <div className="settings-rows settings-pick">
        {all.length === 0 && <p className="settings-note">接口没有返回模型，请自己填写。</p>}
        {all.map((id) => <div className="model-line" key={id}><label>
          <input type="checkbox" checked={chosen.has(id)} disabled={disabled || (!chosen.has(id) && chosen.size >= MOST_MODELS)} onChange={(event) => onChange(event.target.checked ? [...selected, id] : selected.filter((other) => other !== id))} />
          <span>{id}</span>
        </label></div>)}
      </div>
    </section>
  )
}
