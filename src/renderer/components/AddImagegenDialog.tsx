import { useEffect, useState } from "react"
import type { ImagegenAdapterKind, ImagegenQuality } from "../../shared/model.ts"
import { Modal } from "./BundleDialogs.tsx"
import { servicesOf } from "../../shared/provider-services.ts"
import { useKeySource } from "../hooks/use-key-source.ts"
import { KeySourceField } from "./KeySourceField.tsx"
import { Segments, SettingsDetails, SettingsSwitch } from "./SettingsKit.tsx"

interface AdapterPreset {
  adapter: Exclude<ImagegenAdapterKind, "qwen-image-chat">
  name: string
  providerId: string
  label: string
  baseUrl: string
  urlHint: string
  models: string[]
  defaultModel: string
  defaultSize: string
  watermarkOption?: boolean
}

const PRESETS: readonly AdapterPreset[] = [
  {
    adapter: "openai",
    name: "OpenAI",
    providerId: "openai-image",
    label: "OpenAI 图像生成",
    baseUrl: "https://api.openai.com/v1",
    urlHint: "也可以填兼容 OpenAI 的网关。",
    models: ["gpt-image-1", "gpt-image-1-mini", "dall-e-3"],
    defaultModel: "gpt-image-1",
    defaultSize: "1024x1024",
  },
  {
    adapter: "bailian",
    name: "阿里云百炼",
    providerId: "bailian-image",
    label: "阿里云百炼生图",
    baseUrl: "https://dashscope.aliyuncs.com",
    urlHint: "也可以填工作空间专属域名，例如 https://<workspace>.cn-beijing.maas.aliyuncs.com。",
    models: ["qwen-image-3.0-pro", "qwen-image-3.0", "wan2.7-image-pro", "wan2.7-image", "wan2.6-t2i", "z-image-turbo", "wan2.5-t2i-preview"],
    defaultModel: "qwen-image-3.0-pro",
    defaultSize: "1024x1024",
    watermarkOption: true,
  },
  {
    adapter: "gemini",
    name: "Google Gemini",
    providerId: "gemini-image",
    label: "Google Gemini 生图",
    baseUrl: "https://generativelanguage.googleapis.com",
    urlHint: "也可以填 Gemini 的反向代理。",
    models: ["gemini-2.5-flash-image", "gemini-3-pro-image-preview", "imagen-4.0-generate-001", "imagen-4.0-fast-generate-001"],
    defaultModel: "gemini-2.5-flash-image",
    defaultSize: "1024x1024",
  },
]

const SIZE_CHOICES = ["1024x1024", "16:9", "9:16", "4:3", "3:4", "2K", "auto"] as const
const QUALITY_CHOICES: readonly { value: ImagegenQuality; label: string }[] = [
  { value: "standard", label: "标准" },
  { value: "high", label: "高" },
  { value: "fast", label: "快速" },
  { value: "auto", label: "自动" },
]

interface Props {
  open: boolean
  botId: string | null
  /** The engine can use the key of a chat provider for pictures. */
  shareKeys?: boolean
  onClose(): void
  onConfigured(): void
}

/** An id nobody has yet: adding must not replace a provider that is already there. */
const freeId = (wanted: string, taken: readonly string[]): string => {
  let id = wanted
  for (let n = 2; taken.includes(id); n += 1) id = `${wanted}-${n}`
  return id
}

/** Add an image generation provider (OpenAI, Bailian, or Gemini), with the key of a configured chat provider or one typed in the secure-input window. */
export function AddImagegenDialog({ open, botId, shareKeys = false, onClose, onConfigured }: Props) {
  const keys = useKeySource(open && shareKeys ? botId : null, "image")
  const shared = keys.source
  const [adapter, setAdapter] = useState<AdapterPreset["adapter"]>("openai")
  const [providerId, setProviderId] = useState(PRESETS[0]!.providerId)
  const [label, setLabel] = useState(PRESETS[0]!.label)
  const [baseUrl, setBaseUrl] = useState(PRESETS[0]!.baseUrl)
  const [models, setModels] = useState<string[]>([...PRESETS[0]!.models])
  const [defaultModel, setDefaultModel] = useState(PRESETS[0]!.defaultModel)
  const [customModel, setCustomModel] = useState("")
  const [size, setSize] = useState(PRESETS[0]!.defaultSize)
  const [quality, setQuality] = useState<ImagegenQuality>("standard")
  const [watermark, setWatermark] = useState(false)
  const [setDefault, setSetDefault] = useState(true)
  const [phase, setPhase] = useState<"form" | "creating" | "awaiting_key" | "done">("form")
  const [pendingChangeId, setPendingChangeId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const preset = PRESETS.find((p) => p.adapter === adapter) ?? PRESETS[0]!

  const applyPreset = (next: AdapterPreset["adapter"]) => {
    const p = PRESETS.find((item) => item.adapter === next) ?? PRESETS[0]!
    setAdapter(next)
    setProviderId(p.providerId)
    setLabel(p.label)
    setBaseUrl(p.baseUrl)
    setModels([...p.models])
    setDefaultModel(p.defaultModel)
    setSize(p.defaultSize)
    setCustomModel("")
    setError(null)
  }

  // A chosen provider says which service it is and what it is called.
  useEffect(() => {
    if (shared === null) return
    const service = servicesOf(shared)!
    applyPreset(service.image!.adapter)
    setProviderId(`${shared.providerId.slice(0, 110)}-image`)
    setLabel(shared.label); setBaseUrl(service.image!.baseUrl)
    if (!service.official) { setModels([]); setDefaultModel("") }
  }, [shared?.providerId, open])
  useEffect(() => {
    if (shared === null || !keys.found?.length) return
    setModels(keys.found.slice(0, 64)); setDefaultModel(keys.found[0]!)
  }, [keys.found])

  useEffect(() => {
    if (!open) {
      setPhase("form")
      setPendingChangeId(null)
      setError(null)
      setNotice(null)
    }
  }, [open])

  useEffect(() => {
    if (!open || pendingChangeId === null) return
    return window.flybots.onSecureEnded((ended) => {
      if (ended.changeId !== pendingChangeId) return
      if (ended.status === "applied") {
        setPhase("done")
        setNotice("已添加，现在可以在对话里让 Agent 画图。")
        onConfigured()
      } else {
        setPhase("form")
        setPendingChangeId(null)
        setError(ended.message || "没有输入密钥，所以还没有添加。")
      }
    })
  }, [open, pendingChangeId, onConfigured])

  if (!open || botId === null) return null

  const toggleModel = (modelId: string, checked: boolean) => {
    const next = checked ? [...new Set([...models, modelId])] : models.filter((m) => m !== modelId)
    setModels(next)
    if (next.length > 0 && !next.includes(defaultModel)) setDefaultModel(next[0]!)
  }

  const addCustomModel = () => {
    const trimmed = customModel.trim()
    if (trimmed === "") return
    const next = models.includes(trimmed) ? models : [...models, trimmed]
    setModels(next)
    if (defaultModel === "" || !next.includes(defaultModel)) setDefaultModel(trimmed)
    setCustomModel("")
  }

  const canSubmit =
    phase === "form" &&
    keys.sources !== null &&
    providerId.trim() !== "" &&
    label.trim() !== "" &&
    baseUrl.trim() !== "" &&
    models.length > 0

  const submit = async () => {
    if (!canSubmit) return
    setPhase("creating")
    setError(null)
    setNotice(null)
    const values = {
      botId,
      providerId: providerId.trim(),
      label: label.trim(),
      adapter,
      baseUrl: baseUrl.trim(),
      models,
      defaultModel: models.includes(defaultModel) ? defaultModel : models[0]!,
      size,
      quality,
      ...(preset.watermarkOption ? { watermark } : {}),
      setDefault,
    }
    if (shared !== null) {
      const listed = await window.flybots.listImagegenProviders(botId)
      const taken = listed.ok && listed.value.status === "ok" ? listed.value.providers.map((p) => p.providerId) : []
      const added = await window.flybots.updateImagegenProvider({ ...values, providerId: freeId(values.providerId, taken), keyProviderId: shared.providerId })
      if (!added.ok || added.value.status === "unsupported") {
        setPhase("form")
        setError(added.ok ? (added.value as { reason: string }).reason : added.error.message)
        return
      }
      setPhase("done")
      setNotice(`已添加，用的是“${shared.label}”的密钥。现在可以在对话里让 Agent 画图。`)
      onConfigured()
      return
    }
    const r = await window.flybots.addImagegenProvider(values)
    if (!r.ok) {
      setPhase("form")
      setError(r.error.message)
      return
    }
    if (r.value.status === "busy") {
      setPhase("form")
      setError(r.value.message)
      return
    }
    setPendingChangeId(r.value.changeId)
    setPhase("awaiting_key")
  }

  const known = shared === null || servicesOf(shared)!.official
  const candidateModels = [...new Set([...(known ? preset.models : keys.found ?? []), ...models])]
  const busy = phase === "creating" || phase === "awaiting_key"

  return (
    <Modal title="添加生图服务商" busy={busy} onClose={onClose}>
      {phase === "done" ? <p role="status">{notice}</p> : (
        <div className="settings-form">
          <p className="muted">添加后，Agent 可以直接在对话里画图。{shared === null && "密钥在下一步的安全窗口里输入，Flybots 不保存。"}</p>
          <KeySourceField state={keys} disabled={busy} />
          {shared === null && <Segments label="服务商类型" value={adapter} onChange={applyPreset} options={PRESETS.map((item) => ({ value: item.adapter, label: item.name, disabled: busy }))} />}
          <label className="field">
            <span>名称</span>
            <input type="text" value={label} disabled={busy} onChange={(e) => setLabel(e.target.value)} />
          </label>
          {shared === null && <label className="field">
            <span>接口地址</span>
            <input type="text" value={baseUrl} disabled={busy} spellCheck={false} onChange={(e) => setBaseUrl(e.target.value)} />
            <span className="muted field-hint">{preset.urlHint}</span>
          </label>}
          <div className="field">
            <span>模型（已选 {models.length}）</span>
            {!known && candidateModels.length === 0 && <span className="muted field-hint">{keys.found === null ? "正在读取它的模型…" : "没有在它的模型列表里认出生图模型。如果你确定它有，可以在下面填写名称。"}</span>}
            <div className="settings-rows settings-pick">
              {candidateModels.map((id) => <div className="model-line" key={id}><label>
                <input type="checkbox" checked={models.includes(id)} disabled={busy} onChange={(e) => toggleModel(id, e.target.checked)} /><span>{id}</span>
              </label></div>)}
              <div className="model-line">
                <input type="text" aria-label="其他模型" placeholder="其他模型的名称" value={customModel} disabled={busy} spellCheck={false} onChange={(e) => setCustomModel(e.target.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustomModel() } }} />
                <button type="button" disabled={busy || customModel.trim() === ""} onClick={addCustomModel}>添加</button>
              </div>
            </div>
          </div>
          {models.length > 0 && <label className="field">
            <span>默认模型</span>
            <select value={models.includes(defaultModel) ? defaultModel : models[0]!} disabled={busy} onChange={(e) => setDefaultModel(e.target.value)}>
              {models.map((id) => <option key={id} value={id}>{id}</option>)}
            </select>
          </label>}
          <div className="settings-rows">
            <SettingsSwitch title="默认用它画图" checked={setDefault} disabled={busy} onChange={setSetDefault} />
            <SettingsDetails title="更多设置" detail={`${size}，画质${QUALITY_CHOICES.find((choice) => choice.value === quality)!.label}`}>
              <label className="field"><span>尺寸或比例</span>
                <select value={size} disabled={busy} onChange={(e) => setSize(e.target.value)}>
                  {SIZE_CHOICES.map((s) => <option key={s} value={s}>{s === "auto" ? "自动" : s}</option>)}
                </select>
              </label>
              <label className="field"><span>画质</span>
                <select value={quality} disabled={busy} onChange={(e) => setQuality(e.target.value as ImagegenQuality)}>
                  {QUALITY_CHOICES.map((q) => <option key={q.value} value={q.value}>{q.label}</option>)}
                </select>
              </label>
              <label className="field"><span>编号</span>
                <input type="text" value={providerId} disabled={busy} spellCheck={false} onChange={(e) => setProviderId(e.target.value)} />
                <span className="muted field-hint">英文字母、数字和 . _ -，添加后不能改。</span>
              </label>
              {preset.watermarkOption && <label className="toggle">
                <input type="checkbox" checked={watermark} disabled={busy} onChange={(e) => setWatermark(e.target.checked)} /><span>给图片加 AI 水印</span>
              </label>}
            </SettingsDetails>
          </div>
          {error !== null && <p className="note warn" role="alert">{error}</p>}
          {phase === "creating" && <p role="status">正在准备…</p>}
          {phase === "awaiting_key" && <p role="status">请在弹出的安全窗口里输入密钥，完成后这里会继续。</p>}
        </div>
      )}
      <div className="settings-modal-foot">
        {phase === "done" ? <button type="button" className="primary" onClick={onClose}>完成</button> : <>
          <button type="button" disabled={phase === "creating"} onClick={onClose}>{phase === "awaiting_key" ? "先关闭，稍后再输入" : "取消"}</button>
          <button type="button" className="primary" disabled={!canSubmit} onClick={() => { void submit() }}>{shared === null ? "下一步：输入密钥…" : "添加"}</button>
        </>}
      </div>
    </Modal>
  )
}
