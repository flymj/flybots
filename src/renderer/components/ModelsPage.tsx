import { useCallback, useEffect, useState } from "react"
import { MODEL_LOADING_DETAIL, MODEL_LOADING_TEXT, modelsLoading } from "../state/models-loading.ts"
import { isChanged, keptCapabilities, modelOf, modelsWithoutProvider, type ProviderDraft } from "../state/model-config.ts"
import type { AppStatus, BotView, ImagegenDefaultView, ImagegenProviderView, LocalModelChoice, ModelChoiceView, ProviderDiscoveryOutcome, ProviderView } from "../../shared/model.ts"
import { imagegenChanged, ImagegenProviderPane, type ImagegenDraft } from "./ImagegenProviderPane.tsx"
import { keySources } from "../../shared/provider-services.ts"
import type { VoiceSettingsView } from "../../shared/voice.ts"
import { voiceChanged, VoiceProviderPane, type VoiceDraft } from "./VoiceProviderPane.tsx"
import { ModelProviderPane } from "./ModelProviderPane.tsx"
import { OtherModels } from "./ModelTable.tsx"
import { EnginePicker, FeedbackLine, Pill, SettingsFrame, SettingsGroup, SettingsRow, type Feedback } from "./SettingsKit.tsx"

const serviceLabels = { ollama: "Ollama", "lm-studio": "LM Studio" } as const

interface Props {
  /** The engine the page is about. */
  bot: BotView | null
  engines?: readonly BotView[]
  onEngine?(id: string): void
  status: AppStatus | null
  refreshKey?: number
  onAddModel?: (() => void) | undefined
  onAddImagegen?: (() => void) | undefined
  onConnectTOne?: (() => void) | undefined
  onModelChanged(): void
  /** Realtime voice belongs to this computer, not to an engine. Absent or null: not read yet. */
  voice?: VoiceSettingsView | null
  onVoice?(settings: VoiceSettingsView): void
  onAddVoice?: (() => void) | undefined
}

/**
 * The models of the selected VoxLoom: which one is the default, then the providers on the left and a table of the chosen one's models
 * on the right, for chat and for pictures, and what runs on this computer. A provider and its models are edited in one place.
 */
export function ModelsPage({ bot, engines = [], onEngine, status, refreshKey = 0, onAddModel, onAddImagegen, onConnectTOne, onModelChanged, voice = null, onVoice, onAddVoice }: Props) {
  const [models, setModels] = useState<ModelChoiceView[] | null>(null)
  const [unsupported, setUnsupported] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [localModels, setLocalModels] = useState<LocalModelChoice[] | null>(null)
  const [localBusy, setLocalBusy] = useState(false)

  const [providers, setProviders] = useState<ProviderView[] | null>(null)
  const [providersRevision, setProvidersRevision] = useState<number | undefined>(undefined)
  const [providersUnsupported, setProvidersUnsupported] = useState<string | null>(null)
  /** The provider whose models are shown; the first one until another is picked. */
  const [picked, setPicked] = useState<string | null>(null)
  /** What was changed and not saved, by provider. */
  const [drafts, setDrafts] = useState<Record<string, ProviderDraft | null>>({})
  const [imagegenDrafts, setImagegenDrafts] = useState<Record<string, ImagegenDraft | null>>({})
  const [voiceDrafts, setVoiceDrafts] = useState<Record<string, VoiceDraft | null>>({})
  const [voiceBusy, setVoiceBusy] = useState(false)
  /** The engine says its executor has not read the current model configuration yet. */
  const [executorLoading, setExecutorLoading] = useState(false)
  const [providerBusyId, setProviderBusyId] = useState<string | null>(null)

  const [imagegenProviders, setImagegenProviders] = useState<ImagegenProviderView[] | null>(null)
  const [imagegenDefault, setImagegenDefault] = useState<ImagegenDefaultView | null>(null)
  const [imagegenRevision, setImagegenRevision] = useState<number | undefined>(undefined)
  const [imagegenCanManage, setImagegenCanManage] = useState(false)
  const [imagegenUnsupported, setImagegenUnsupported] = useState<string | null>(null)
  const [imagegenBusyId, setImagegenBusyId] = useState<string | null>(null)

  const botId = bot?.kind === "voxloom" ? bot.id : null
  const canDiscoverLocal = bot?.id === "voxloom" && status?.sidecar.state === "running" && status.sidecar.bundled !== undefined

  const warn = (error: { message: string; code: string }): void => setFeedback({ tone: "warn", text: `${error.message} (${error.code})` })
  const say = (text: string): void => setFeedback({ tone: "ok", text })

  const refresh = useCallback(async (): Promise<ModelChoiceView[] | null> => {
    if (botId === null) return null
    const [mRes, pRes, igRes] = await Promise.all([
      window.flybots.listModels(botId),
      window.flybots.listProviders(botId),
      typeof window.flybots.listImagegenProviders === "function" ? window.flybots.listImagegenProviders(botId) : Promise.resolve(null),
    ])
    let listedModels: ModelChoiceView[] | null = null
    // The providers come from another list: they are shown even when this one cannot be read.
    if (!mRes.ok) warn(mRes.error)
    else if (mRes.value.status === "unsupported") { setUnsupported(mRes.value.reason); setModels([]); listedModels = [] }
    else { setUnsupported(null); setModels(mRes.value.models); listedModels = mRes.value.models }
    if (mRes.ok) setExecutorLoading(modelsLoading(mRes.value))

    if (pRes.ok) {
      if (pRes.value.status === "unsupported") { setProvidersUnsupported(pRes.value.reason); setProviders(null) }
      else { setProvidersUnsupported(null); setProviders(pRes.value.providers); setProvidersRevision(pRes.value.revision) }
    } else {
      setProviders(null)
      setProvidersUnsupported(`${pRes.error.message} (${pRes.error.code})`)
    }

    if (igRes !== null) {
      if (igRes.ok) {
        if (igRes.value.status === "unsupported") {
          setImagegenUnsupported(igRes.value.reason)
          setImagegenProviders(null)
        } else {
          setImagegenUnsupported(null)
          setImagegenProviders(igRes.value.providers)
          setImagegenDefault(igRes.value.defaultImagegen)
          setImagegenRevision(igRes.value.revision)
          setImagegenCanManage(igRes.value.canManage)
        }
      } else {
        setImagegenProviders(null)
        setImagegenUnsupported(`${igRes.error.message} (${igRes.error.code})`)
      }
    }
    return listedModels
  }, [botId])

  useEffect(() => { void refresh() }, [refresh, refreshKey])

  const setDefault = async (modelId: string): Promise<void> => {
    if (botId === null) return
    setBusyId(modelId); setFeedback(null)
    const r = await window.flybots.setDefaultModel(botId, modelId)
    if (!r.ok) { setBusyId(null); warn(r.error); return }
    say(r.value.status === "unchanged" ? "它已经是默认模型了。" : "默认模型已更新。")
    // VoxLoom reconciles the tenant's default model asynchronously (usually <= 1-2s); wait briefly so the Default chip flips right away.
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const latest = await refresh()
      if (latest === null || latest.some((model) => model.id === modelId && model.isDefault)) break
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    setBusyId(null)
    onModelChanged()
  }

  const scanLocal = async (): Promise<void> => {
    setLocalBusy(true); setFeedback(null)
    const r = await window.flybots.discoverLocalModels()
    setLocalBusy(false)
    if (!r.ok) { setFeedback({ tone: "warn", text: r.error.message }); return }
    setLocalModels(r.value)
  }

  const useLocal = async (choice: LocalModelChoice): Promise<void> => {
    setLocalBusy(true); setFeedback(null)
    const r = await window.flybots.useLocalModel(choice)
    setLocalBusy(false)
    if (!r.ok) { setFeedback({ tone: "warn", text: r.error.message }); return }
    say(r.value.message)
    await refresh()
    onModelChanged()
  }

  const discover = async (p: ProviderView): Promise<ProviderDiscoveryOutcome | null> => {
    if (botId === null) return null
    setProviderBusyId(p.providerId); setFeedback(null)
    const r = await window.flybots.discoverStoredProvider(botId, p.providerId)
    setProviderBusyId(null)
    if (!r.ok) { warn(r.error); return null }
    if (r.value.status === "listed") say(`${p.label} 连接正常，有 ${r.value.models.length} 个模型。勾选要用的，再保存。`)
    return r.value
  }

  const saveProvider = async (p: ProviderView, draft: ProviderDraft): Promise<boolean> => {
    if (botId === null || draft.models.length === 0) return false
    setProviderBusyId(p.providerId); setFeedback(null)
    const r = await window.flybots.updateProvider({
      botId,
      providerId: p.providerId,
      label: draft.label.trim() || p.providerId,
      baseUrl: draft.baseUrl.trim(),
      apiFormat: draft.apiFormat,
      models: draft.models,
      sharedModels: draft.models,
      modelCapabilities: keptCapabilities(draft),
      ...(providersRevision === undefined ? {} : { revision: providersRevision }),
    })
    setProviderBusyId(null)
    if (!r.ok) { warn(r.error); return false }
    if (r.value.status === "unsupported") { setFeedback({ tone: "warn", text: r.value.reason }); return false }
    setProviders(r.value.providers)
    setProvidersRevision(r.value.revision)
    say("已保存，模型配置会自动重新载入。")
    void refresh().then(onModelChanged)
    return true
  }

  const rotateKey = async (p: ProviderView): Promise<void> => {
    if (botId === null) return
    setProviderBusyId(p.providerId); setFeedback(null)
    const r = await window.flybots.rotateProviderKey(botId, p.providerId, providersRevision)
    setProviderBusyId(null)
    if (!r.ok) { warn(r.error); return }
    if (r.value.status === "busy") { setFeedback({ tone: "warn", text: r.value.message }); return }
    say(`请在弹出的安全窗口里输入“${p.label}”的新密钥。`)
  }

  const deleteProvider = async (providerId: string): Promise<void> => {
    if (botId === null) return
    setProviderBusyId(providerId); setFeedback(null)
    const r = await window.flybots.removeProvider(botId, providerId, providersRevision)
    setProviderBusyId(null)
    if (!r.ok) { warn(r.error); return }
    if (r.value.status === "unsupported") { setFeedback({ tone: "warn", text: r.value.reason }); return }
    setProviders(r.value.providers)
    setProvidersRevision(r.value.revision)
    setPicked(null)
    say("已删除。")
    await refresh()
    onModelChanged()
  }

  const saveImagegenProvider = async (p: ImagegenProviderView, draft: ImagegenDraft): Promise<boolean> => {
    if (botId === null || draft.models.length === 0) return false
    setImagegenBusyId(p.providerId); setFeedback(null)
    const r = await window.flybots.updateImagegenProvider({
      botId,
      providerId: p.providerId,
      label: draft.label.trim() || p.providerId,
      ...(draft.baseUrl.trim() === "" ? {} : { baseUrl: draft.baseUrl.trim() }),
      models: draft.models,
      defaultModel: draft.models.includes(draft.defaultModel) ? draft.defaultModel : draft.models[0]!,
      size: draft.size,
      quality: draft.quality,
      ...(imagegenRevision === undefined ? {} : { revision: imagegenRevision }),
    })
    setImagegenBusyId(null)
    if (!r.ok) { warn(r.error); return false }
    if (r.value.status === "unsupported") { setFeedback({ tone: "warn", text: r.value.reason }); return false }
    setImagegenProviders(r.value.providers)
    setImagegenDefault(r.value.defaultImagegen)
    setImagegenRevision(r.value.revision)
    say("已保存，马上生效。")
    return true
  }

  const shareImagegenKey = async (p: ImagegenProviderView, keyProviderId: string): Promise<void> => {
    if (botId === null) return
    setImagegenBusyId(p.providerId); setFeedback(null)
    const r = await window.flybots.updateImagegenProvider({ botId, providerId: p.providerId, keyProviderId, ...(imagegenRevision === undefined ? {} : { revision: imagegenRevision }) })
    setImagegenBusyId(null)
    if (!r.ok) { warn(r.error); return }
    if (r.value.status === "unsupported") { setFeedback({ tone: "warn", text: r.value.reason }); return }
    setImagegenProviders(r.value.providers)
    setImagegenRevision(r.value.revision)
    say("已改用同一个密钥，原来单独保存的已删除。")
  }

  const rotateImagegenKey = async (p: ImagegenProviderView): Promise<void> => {
    if (botId === null) return
    setImagegenBusyId(p.providerId); setFeedback(null)
    const r = await window.flybots.rotateImagegenProviderKey(botId, p.providerId, imagegenRevision)
    setImagegenBusyId(null)
    if (!r.ok) { warn(r.error); return }
    if (r.value.status === "busy") { setFeedback({ tone: "warn", text: r.value.message }); return }
    say(`请在弹出的安全窗口里输入“${p.label}”的新密钥。`)
  }

  const makeDefaultImagegen = async (p: ImagegenProviderView, model: string): Promise<void> => {
    if (botId === null) return
    setImagegenBusyId(p.providerId); setFeedback(null)
    const r = await window.flybots.setDefaultImagegen(botId, p.providerId, model)
    setImagegenBusyId(null)
    if (!r.ok) { warn(r.error); return }
    if (r.value.status === "unsupported") { setFeedback({ tone: "warn", text: r.value.reason }); return }
    setImagegenProviders(r.value.providers)
    setImagegenDefault(r.value.defaultImagegen)
    setImagegenRevision(r.value.revision)
    say(`默认用 ${model} 生图。`)
  }

  const deleteImagegenProvider = async (providerId: string): Promise<void> => {
    if (botId === null) return
    setImagegenBusyId(providerId); setFeedback(null)
    const r = await window.flybots.removeImagegenProvider(botId, providerId, imagegenRevision)
    setImagegenBusyId(null)
    if (!r.ok) { warn(r.error); return }
    if (r.value.status === "unsupported") { setFeedback({ tone: "warn", text: r.value.reason }); return }
    setImagegenProviders(r.value.providers)
    setImagegenDefault(r.value.defaultImagegen)
    setImagegenRevision(r.value.revision)
    setPicked(null)
    say("已删除。")
  }

  const changeVoice = async (call: () => ReturnType<typeof window.flybots.setDefaultVoice>, done: string): Promise<void> => {
    setVoiceBusy(true); setFeedback(null)
    const r = await call()
    setVoiceBusy(false)
    if (!r.ok) { warn(r.error); return }
    onVoice?.(r.value)
    say(done)
  }
  const saveVoice = async (call: () => ReturnType<typeof window.flybots.saveVoiceProvider>, label: string): Promise<boolean> => {
    setVoiceBusy(true); setFeedback(null)
    const r = await call()
    setVoiceBusy(false)
    if (!r.ok) { warn(r.error); return false }
    if (r.value.status === "busy") { setFeedback({ tone: "warn", text: r.value.message }); return false }
    if (r.value.status === "awaiting_key") { say(`请在弹出的安全窗口里输入“${label}”的密钥，输入后才会保存。`); return false }
    onVoice?.(r.value.settings)
    say("已保存，下次通话生效。")
    return true
  }

  if (bot === null || bot.kind !== "voxloom") {
    return <SettingsFrame title="模型" intro="还没有可以设置模型的引擎。">{null}</SettingsFrame>
  }

  const list = models ?? []
  const known = providersUnsupported === null ? providers ?? [] : []
  const rest = modelsWithoutProvider(list, known)
  const chatModels = rest.filter((model) => !model.id.startsWith("acp:"))
  const commandLine = rest.filter((model) => model.id.startsWith("acp:"))
  const defaultModel = list.find((model) => model.isDefault)
  const canPick = known.length > 0 || chatModels.length > 0
  const images = imagegenProviders ?? []
  const sharing = bot.capabilities?.providerKeyReuse === true
  const sourcesAt = (kind: "image" | "voice", at: string | undefined) => (sharing && at !== undefined ? keySources(known, kind, at) : [])
  const sources = [
    ...known.map((p) => ({ key: `chat:${p.providerId}`, label: p.label, count: p.models.length, changed: drafts[p.providerId] != null && isChanged(p, drafts[p.providerId]!), pane: <ModelProviderPane key={`chat:${p.providerId}`} provider={p} models={list} edited={drafts[p.providerId] ?? null} busy={providerBusyId === p.providerId}
      onEdit={(draft) => setDrafts((current) => ({ ...current, [p.providerId]: draft }))} onDiscover={() => discover(p)} onSave={(draft) => saveProvider(p, draft)}
      onRotateKey={() => { void rotateKey(p) }} onRemove={() => { void deleteProvider(p.providerId) }} /> })),
    ...(chatModels.length === 0 ? [] : [{ key: "other", label: known.length === 0 ? "全部模型" : "其他", count: chatModels.length, changed: false, pane: <OtherModels key="other" models={chatModels} /> }]),
  ]
  const imageSources = images.map((p) => ({ key: `image:${p.providerId}`, label: p.label, count: p.models.length, changed: imagegenChanged(p, imagegenDrafts[p.providerId] ?? null), pane: <ImagegenProviderPane key={`image:${p.providerId}`} provider={p} current={imagegenDefault} canManage={imagegenCanManage} edited={imagegenDrafts[p.providerId] ?? null} busy={imagegenBusyId === p.providerId}
    onEdit={(draft) => setImagegenDrafts((current) => ({ ...current, [p.providerId]: draft }))} onSave={(draft) => saveImagegenProvider(p, draft)}
    keyLabel={known.find((item) => item.providerId === p.keyProviderId)?.label} keySources={sourcesAt("image", p.baseUrl)} onShareKey={(id) => { void shareImagegenKey(p, id) }}
    onRotateKey={() => { void rotateImagegenKey(p) }} onRemove={() => { void deleteImagegenProvider(p.providerId) }} /> }))
  const refreshVoice = async (id: string): Promise<void> => {
    setVoiceBusy(true); setFeedback(null)
    const r = await window.flybots.refreshVoiceModels(id)
    setVoiceBusy(false)
    if (!r.ok) { warn(r.error); return }
    onVoice?.(r.value.settings)
    say(r.value.discovered.length > 0 ? `已刷新，获取到 ${r.value.discovered.length} 个实时语音模型。` : "接口可连通，未发现额外实时语音模型。")
  }
  const voices = voice?.providers ?? []
  const voiceSources = voices.map((p) => ({ key: `voice:${p.id}`, label: p.label, count: p.models.length, changed: voiceChanged(p, voiceDrafts[p.id] ?? null), pane: <VoiceProviderPane key={`voice:${p.id}`} provider={p} current={voice?.current ?? null} edited={voiceDrafts[p.id] ?? null} busy={voiceBusy}
    onEdit={(draft) => setVoiceDrafts((current) => ({ ...current, [p.id]: draft }))} onRefresh={() => { void refreshVoice(p.id) }} onSave={(draft) => saveVoice(() => window.flybots.saveVoiceProvider({ id: p.id, protocol: p.protocol, ...draft }), p.label)}
    keySources={sourcesAt("voice", p.url)} onShareKey={(providerId) => { void saveVoice(() => window.flybots.saveVoiceProvider({ id: p.id, label: p.label, protocol: p.protocol, url: p.url, models: p.models, voice: p.voice, from: { botId: bot.id, providerId } }), p.label) }}
    onRotateKey={() => { void saveVoice(() => window.flybots.changeVoiceKey(p.id), p.label) }} onRemove={() => { setPicked(null); void changeVoice(() => window.flybots.removeVoiceProvider(p.id), "已删除。") }} /> }))
  const everySource = [...sources, ...imageSources, ...voiceSources]
  const shown = everySource.find((source) => source.key === picked) ?? everySource[0]
  const sourceButtons = (rows: typeof sources) => rows.map((source) => <button key={source.key} type="button" aria-current={source.key === shown?.key ? "true" : undefined} onClick={() => setPicked(source.key)}>
    <span>{source.label}</span>{source.changed ? <Pill tone="warn">未保存</Pill> : <small>{source.count}</small>}
  </button>)

  return (
    <SettingsFrame wide title="模型" intro={`${bot.name} 的 Agent 能用的模型。`} action={<>
      {onEngine !== undefined && <EnginePicker engines={engines} value={bot.id} onPick={onEngine} />}
      {onConnectTOne !== undefined && <button type="button" onClick={onConnectTOne}>连接 T-One…</button>}
      {onAddModel !== undefined && <button type="button" className="primary" onClick={onAddModel}>添加服务商…</button>}
    </>}>
      <FeedbackLine feedback={feedback} />
      {executorLoading && <p className="settings-banner" role="status" data-models-loading="">{MODEL_LOADING_TEXT} {MODEL_LOADING_DETAIL}</p>}
      {unsupported !== null && <p className="settings-banner warn" role="status">{unsupported}</p>}

      {(canPick || images.length > 0 || voices.length > 0) && <SettingsGroup label="默认模型">
        {canPick && <SettingsRow title="默认模型" detail={defaultModel === undefined ? "还没有选。选好后，新建的 Agent 会自动用它。" : "新建的 Agent，和没有单独指定模型的 Agent，都用它。"} control={
          <select aria-label="默认模型" value={defaultModel?.id ?? ""} disabled={busyId !== null} onChange={(event) => { void setDefault(event.target.value) }}>
            {defaultModel === undefined && <option value="" disabled>请选择…</option>}
            {known.map((p) => <optgroup key={p.providerId} label={p.label}>{p.models.flatMap((id) => { const model = modelOf(list, p.providerId, id); return model === undefined ? [] : [<option key={model.id} value={model.id}>{id}</option>] })}</optgroup>)}
            {chatModels.length > 0 && (known.length > 0 ? <optgroup label="其他">{chatModels.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}</optgroup> : chatModels.map((model) => <option key={model.id} value={model.id}>{model.label}</option>))}
          </select>} />}
        {images.length > 0 && <SettingsRow title="默认生图模型" detail="Agent 画图时用它。" control={
          <select aria-label="默认生图模型" value={imagegenDefault === null ? "" : JSON.stringify([imagegenDefault.providerId, imagegenDefault.model])} disabled={!imagegenCanManage || imagegenBusyId !== null}
            onChange={(event) => { const [providerId, model] = JSON.parse(event.target.value) as [string, string]; const p = images.find((item) => item.providerId === providerId); if (p !== undefined) void makeDefaultImagegen(p, model) }}>
            {imagegenDefault === null && <option value="" disabled>请选择…</option>}
            {images.map((p) => <optgroup key={p.providerId} label={p.label}>{p.models.map((id) => <option key={id} value={JSON.stringify([p.providerId, id])}>{id}</option>)}</optgroup>)}
          </select>} />}
        {voices.length > 0 && <SettingsRow title="默认语音模型" detail="在对话里打电话时用它。" control={
          <select aria-label="默认语音模型" value={voice?.current == null ? "" : JSON.stringify([voice.current.id, voice.current.model])} disabled={voiceBusy}
            onChange={(event) => { const [id, model] = JSON.parse(event.target.value) as [string, string]; void changeVoice(() => window.flybots.setDefaultVoice({ id, model }), `通话默认用 ${model}。`) }}>
            {voices.map((p) => <optgroup key={p.id} label={p.label}>{p.models.map((id) => <option key={id} value={JSON.stringify([p.id, id])}>{id}</option>)}</optgroup>)}
          </select>} />}
      </SettingsGroup>}

      <SettingsGroup label="服务商和模型">
        {models === null && (feedback?.tone === "warn"
          ? <SettingsRow title="没有读取到模型" control={<button type="button" onClick={() => { setFeedback(null); void refresh() }}>重试</button>} />
          : <p className="settings-note">正在读取…</p>)}
        {models !== null && !canPick && unsupported === null && <p className="settings-note">{commandLine.length === 0 ? "还没有模型。添加一个服务商，它的模型会列在这里。" : "还没有添加服务商。Agent 现在能选的是下面“这台电脑上的”命令行工具。"}</p>}
        {providersUnsupported !== null && <p className="settings-note" role="status">{providersUnsupported}</p>}
        {shown !== undefined && <div className="settings-split">
          <nav className="settings-sources" aria-label="服务商">
            {sources.length > 0 && <><h3>对话</h3>{sourceButtons(sources)}</>}
            {imageSources.length > 0 && <><h3>生图</h3>{sourceButtons(imageSources)}</>}
            {voiceSources.length > 0 && <><h3>实时语音</h3>{sourceButtons(voiceSources)}</>}
          </nav>
          <div className="settings-pane">{shown.pane}</div>
        </div>}
        {imagegenUnsupported === null && imagegenProviders !== null && (images.length === 0 || (imagegenCanManage && onAddImagegen !== undefined)) && <SettingsRow title="生图服务商" detail="添加 OpenAI、阿里云百炼或 Google Gemini 后，Agent 可以直接在对话里画图。"
          control={imagegenCanManage && onAddImagegen !== undefined ? <button type="button" onClick={onAddImagegen}>添加…</button> : undefined} />}
        {onAddVoice !== undefined && voice !== null && <SettingsRow title="实时语音" detail={voices.length === 0 ? "添加阿里云百炼或 OpenAI 的实时语音模型后，就能在对话里和 Agent 打电话。" : "只在这台电脑上使用。可以共用对话服务商的密钥，也可以单独输入。"} control={<button type="button" onClick={onAddVoice}>添加…</button>} />}
        {imagegenUnsupported !== null && <SettingsRow title="生图服务商" detail={<span role="status">{imagegenUnsupported}</span>} />}
      </SettingsGroup>

      {(canDiscoverLocal || commandLine.length > 0) && <SettingsGroup title="这台电脑上的">
        {canDiscoverLocal && <SettingsRow title="Ollama 和 LM Studio" detail={localModels === null ? "查找正在这台电脑上运行的模型。" : localModels.length === 0 ? "没有找到。先在 Ollama 或 LM Studio 里载入一个模型，再查找一次。" : `找到 ${localModels.length} 个。`}
          control={<button type="button" disabled={localBusy} onClick={() => { void scanLocal() }}>{localBusy ? "请稍等…" : localModels === null ? "查找" : "再查找一次"}</button>} />}
        {canDiscoverLocal && (localModels ?? []).map((choice) => <SettingsRow key={`${choice.service}/${choice.model}`} title={choice.model} detail={serviceLabels[choice.service]}
          control={<button type="button" disabled={localBusy} onClick={() => { void useLocal(choice) }}>设为默认</button>} />)}
        {commandLine.map((model) => <SettingsRow key={model.id} title={model.label} detail="命令行工具，可以在 Agent 的设置里选它。" />)}
      </SettingsGroup>}
    </SettingsFrame>
  )
}
