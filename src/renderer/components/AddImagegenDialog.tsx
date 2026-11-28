import { useEffect, useState } from "react"
import type { ImagegenAdapterKind, ImagegenQuality } from "../../shared/model.ts"
import { Modal } from "./BundleDialogs.tsx"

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
    urlHint: "支持官方 https://api.openai.com/v1 或 OpenAI 兼容网关地址",
    models: ["gpt-image-1", "gpt-image-1-mini", "dall-e-3"],
    defaultModel: "gpt-image-1",
    defaultSize: "1024x1024",
  },
  {
    adapter: "bailian",
    name: "阿里云百炼 (Bailian)",
    providerId: "bailian-image",
    label: "阿里云百炼生图",
    baseUrl: "https://dashscope.aliyuncs.com",
    urlHint: "默认 https://dashscope.aliyuncs.com，也支持工作空间专属域名如 https://<workspace>.cn-beijing.maas.aliyuncs.com",
    models: ["qwen-image-3.0-pro", "qwen-image-3.0", "wan2.7-image-pro", "wan2.7-image", "wan2.6-t2i", "z-image-turbo", "wan2.5-t2i-preview"],
    defaultModel: "qwen-image-3.0-pro",
    defaultSize: "1024x1024",
    watermarkOption: true,
  },
  {
    adapter: "gemini",
    name: "Google Gemini / Imagen",
    providerId: "gemini-image",
    label: "Google Gemini 生图",
    baseUrl: "https://generativelanguage.googleapis.com",
    urlHint: "支持官方 https://generativelanguage.googleapis.com 或 Gemini 反向代理地址",
    models: ["gemini-2.5-flash-image", "gemini-3-pro-image-preview", "imagen-4.0-generate-001", "imagen-4.0-fast-generate-001"],
    defaultModel: "gemini-2.5-flash-image",
    defaultSize: "1024x1024",
  },
]

const SIZE_CHOICES = ["1024x1024", "16:9", "9:16", "4:3", "3:4", "2K", "auto"] as const
const QUALITY_CHOICES: readonly { value: ImagegenQuality; label: string }[] = [
  { value: "standard", label: "Standard (推荐)" },
  { value: "high", label: "High (高画质)" },
  { value: "fast", label: "Fast (快速)" },
  { value: "auto", label: "Auto" },
]

interface Props {
  open: boolean
  botId: string | null
  onClose(): void
  onConfigured(): void
}

/** Add an image generation provider (OpenAI, Bailian, or Gemini). API key is always entered in the secure-input window. */
export function AddImagegenDialog({ open, botId, onClose, onConfigured }: Props) {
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
        setNotice("生图模型已配置完成，现在可以直接在对话中让 Agent 生图了。")
        onConfigured()
      } else {
        setPhase("form")
        setPendingChangeId(null)
        setError(ended.message || "未完成密钥录入。")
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
    providerId.trim() !== "" &&
    label.trim() !== "" &&
    baseUrl.trim() !== "" &&
    models.length > 0

  const submit = async () => {
    if (!canSubmit) return
    setPhase("creating")
    setError(null)
    setNotice(null)
    const r = await window.flybots.addImagegenProvider({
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
    })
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

  const candidateModels = [...new Set([...preset.models, ...models])]
  const busy = phase === "creating" || phase === "awaiting_key"

  return (
    <Modal title="配置生图模型" busy={busy} onClose={onClose}>
      {phase === "done" ? (
        <>
          <p role="status">{notice}</p>
          <div className="choices">
            <button type="button" className="primary" onClick={onClose}>完成</button>
          </div>
        </>
      ) : (
        <div className="form">
          <p className="muted">配置后，Agent 即可直接生图并在对话内展示。API 密钥将在下一步的安全窗口中输入，仅存于宿主。</p>

          <div className="field">
            <span>生图服务商类型</span>
            <div className="choices">
              {PRESETS.map((item) => (
                <button
                  key={item.adapter}
                  type="button"
                  className={adapter === item.adapter ? "primary" : "quiet"}
                  disabled={busy}
                  onClick={() => applyPreset(item.adapter)}
                >
                  {item.name}
                </button>
              ))}
            </div>
          </div>

          <label className="field">
            <span>提供方 ID</span>
            <input type="text" value={providerId} disabled={busy} spellCheck={false} onChange={(e) => setProviderId(e.target.value)} />
          </label>

          <label className="field">
            <span>显示名称</span>
            <input type="text" value={label} disabled={busy} onChange={(e) => setLabel(e.target.value)} />
          </label>

          <label className="field">
            <span>接口地址 (Base URL)</span>
            <input type="text" value={baseUrl} disabled={busy} spellCheck={false} onChange={(e) => setBaseUrl(e.target.value)} />
            <span className="muted field-hint">{preset.urlHint}</span>
          </label>

          <div className="field">
            <span>可用生图模型（已选 {models.length}）</span>
            <div className="choices">
              {candidateModels.map((id) => (
                <label key={id} className="toggle">
                  <input type="checkbox" checked={models.includes(id)} disabled={busy} onChange={(e) => toggleModel(id, e.target.checked)} />
                  <span>{id}</span>
                </label>
              ))}
            </div>
            <div className="choices" style={{ marginTop: "6px" }}>
              <input
                type="text"
                placeholder="手动添加自定义模型 ID"
                value={customModel}
                disabled={busy}
                spellCheck={false}
                onChange={(e) => setCustomModel(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addCustomModel() } }}
              />
              <button type="button" disabled={busy || customModel.trim() === ""} onClick={addCustomModel}>添加</button>
            </div>
          </div>

          {models.length > 0 && (
            <label className="field">
              <span>默认模型</span>
              <select value={models.includes(defaultModel) ? defaultModel : models[0]!} disabled={busy} onChange={(e) => setDefaultModel(e.target.value)}>
                {models.map((id) => <option key={id} value={id}>{id}</option>)}
              </select>
            </label>
          )}

          <div className="choices">
            <label className="field" style={{ flex: 1 }}>
              <span>默认尺寸 / 比例</span>
              <select value={size} disabled={busy} onChange={(e) => setSize(e.target.value)}>
                {SIZE_CHOICES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </label>
            <label className="field" style={{ flex: 1 }}>
              <span>默认画质</span>
              <select value={quality} disabled={busy} onChange={(e) => setQuality(e.target.value as ImagegenQuality)}>
                {QUALITY_CHOICES.map((q) => <option key={q.value} value={q.value}>{q.label}</option>)}
              </select>
            </label>
          </div>

          {preset.watermarkOption && (
            <label className="toggle">
              <input type="checkbox" checked={watermark} disabled={busy} onChange={(e) => setWatermark(e.target.checked)} />
              <span>添加 AI 水印（默认关闭）</span>
            </label>
          )}

          <label className="toggle">
            <input type="checkbox" checked={setDefault} disabled={busy} onChange={(e) => setSetDefault(e.target.checked)} />
            <span>设为平台默认生图提供方</span>
          </label>

          {error !== null && <p className="note warn" role="alert">{error}</p>}
          {phase === "creating" && <p role="status">正在准备安全录入…</p>}
          {phase === "awaiting_key" && <p role="status">请在弹出的安全窗口中输入 API 密钥并确认。</p>}

          <div className="choices">
            <button type="button" className="primary" disabled={!canSubmit} onClick={() => { void submit() }}>
              下一步：输入 API 密钥…
            </button>
            <button type="button" disabled={phase === "creating"} onClick={onClose}>
              {phase === "awaiting_key" ? "关闭（变更仍在等待）" : "取消"}
            </button>
          </div>
        </div>
      )}
    </Modal>
  )
}
