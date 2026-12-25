// The words and small rules of the models page: one provider with its models, edited in one place.
import type { DeclaredModelCapabilities, ModelChoiceView, ModelContextWindowSource, ModelReasoningView, ProviderView } from "../../shared/model.ts"

export const CONTEXT_WINDOW_PRESETS = [32_000, 64_000, 128_000, 200_000, 256_000, 272_000, 400_000, 512_000, 1_000_000, 2_000_000] as const

export function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) {
    const millions = tokens / 1_000_000
    const rounded = Number(millions.toFixed(1))
    return `${rounded}M`
  }
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k`
  return String(tokens)
}

export function contextWindowSourceTitle(tokens: number, source?: ModelContextWindowSource): string {
  const exact = `上下文窗口 ${tokens.toLocaleString("en-US")} tokens`
  switch (source) {
    case "explicit": return `${exact}（你设置的）`
    case "provider": return `${exact}（服务商给出的）`
    case "default": return `${exact}（模型目录里的默认值）`
    case "family_default": return `${exact}（按模型系列推断）`
    case "fallback": return `${exact}（估计值，如果实际更大，请在模型的“参数”里改）`
    default: return exact
  }
}

/** Merge a hand-typed model id into the editor's selection; a blank or already-selected id only clears the box. */
export function withManualModel(models: string[], manual: string): { models: string[]; manual: string } {
  const id = manual.trim()
  if (id === "" || models.includes(id)) return { models, manual: "" }
  return { models: [...models, id], manual: "" }
}

/** What a provider's models are changed to before it is saved. */
export interface ProviderDraft { label: string; baseUrl: string; apiFormat: ProviderView["apiFormat"]; models: string[]; capabilities: DeclaredModelCapabilities }

export const draftOf = (p: ProviderView): ProviderDraft => ({
  label: p.label, baseUrl: p.baseUrl, apiFormat: p.apiFormat, models: [...p.models], capabilities: p.modelCapabilities === undefined ? {} : structuredClone(p.modelCapabilities),
})

type Capability = DeclaredModelCapabilities[string]
/** One override set, or taken back with `undefined`; a model without any has no entry. */
export function withCapability(all: DeclaredModelCapabilities, model: string, patch: { [K in keyof Capability]: Capability[K] | undefined }): DeclaredModelCapabilities {
  const entry = Object.fromEntries(Object.entries({ ...all[model], ...patch }).filter(([, value]) => value !== undefined)) as Capability
  const { [model]: _old, ...rest } = all
  return Object.keys(entry).length === 0 ? rest : { ...rest, [model]: entry }
}

/** Only the overrides of models that are kept. */
export const keptCapabilities = (draft: ProviderDraft): DeclaredModelCapabilities =>
  Object.fromEntries(draft.models.flatMap((id) => draft.capabilities[id] === undefined ? [] : [[id, draft.capabilities[id]]]))

const sorted = (value: DeclaredModelCapabilities): string => JSON.stringify(Object.keys(value).sort().map((id) => [id, value[id]!.contextWindow, value[id]!.imageInput, value[id]!.pdfInput]))
export function isChanged(p: ProviderView, draft: ProviderDraft): boolean {
  return draft.label !== p.label || draft.baseUrl !== p.baseUrl || draft.apiFormat !== p.apiFormat
    || draft.models.length !== p.models.length || draft.models.some((id) => !p.models.includes(id))
    || sorted(keptCapabilities(draft)) !== sorted(p.modelCapabilities ?? {})
}

/** The engine's id of a provider's model. */
export const modelOf = (models: readonly ModelChoiceView[], providerId: string, id: string): ModelChoiceView | undefined =>
  models.find((model) => model.id === `${providerId}.${id}`) ?? models.find((model) => model.id === id)

/** The models no listed provider has: command line Agents, and those of an engine that does not say its providers. */
export function modelsWithoutProvider(models: readonly ModelChoiceView[], providers: readonly ProviderView[]): ModelChoiceView[] {
  const owned = new Set(providers.flatMap((p) => p.models.map((id) => modelOf(models, p.providerId, id)?.id)))
  return models.filter((model) => !owned.has(model.id))
}

/** Where a provider is, short: the host of its address. */
export function hostOf(url: string | undefined): string {
  if (url === undefined || url === "") return ""
  try { return new URL(url).host } catch { return url }
}

export const MODELS_PER_PAGE = 10
/** One page of the models that match; a page that no longer exists becomes the last one. */
export function pageOf(ids: readonly string[], filter: string, wanted: number): { shown: string[]; page: number; pages: number; total: number } {
  const query = filter.trim().toLowerCase()
  const matching = ids.filter((id) => id.toLowerCase().includes(query))
  const pages = Math.max(1, Math.ceil(matching.length / MODELS_PER_PAGE))
  const page = Math.min(Math.max(0, wanted), pages - 1)
  return { shown: matching.slice(page * MODELS_PER_PAGE, (page + 1) * MODELS_PER_PAGE), page, pages, total: matching.length }
}

const LEVELS: Record<string, string> = { none: "关", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "很高", max: "最高", ultra: "极限" }
const levelName = (level: string): string => LEVELS[level] ?? level
const offered = (reasoning: ModelReasoningView): string[] => reasoning.levels.filter((level) => level !== "none" || reasoning.offAllowed !== false)
/** How deep a model can think, from its lowest level to its deepest. */
export function reasoningLabel(reasoning: ModelReasoningView | undefined): string {
  const levels = reasoning === undefined ? [] : offered(reasoning)
  if (levels.length === 0) return "—"
  return levels.length === 1 ? levelName(levels[0]!) : `${levelName(levels[0]!)} – ${levelName(levels.at(-1)!)}`
}
export function reasoningTitle(reasoning: ModelReasoningView | undefined): string {
  if (reasoning === undefined || offered(reasoning).length === 0) return "没有可以调的思考深度"
  return `可选：${offered(reasoning).map(levelName).join("、")}${reasoning.default === undefined ? "" : `；默认：${levelName(reasoning.default)}`}`
}

/** What a model takes besides text, as one choice. */
export type ModelInputs = "text" | "image" | "pdf" | "image-pdf"
export const INPUTS: ReadonlyArray<[ModelInputs, string]> = [["text", "仅文字"], ["image", "图片"], ["pdf", "PDF"], ["image-pdf", "图片、PDF"]]
export const inputsOf = (cap: { imageInput?: boolean; pdfInput?: boolean }): ModelInputs => cap.imageInput === true ? cap.pdfInput === true ? "image-pdf" : "image" : cap.pdfInput === true ? "pdf" : "text"
export const inputsLabel = (cap: { imageInput?: boolean; pdfInput?: boolean }): string => INPUTS.find(([value]) => value === inputsOf(cap))![1]
/** The two overrides one choice stands for; "" hands both back to the engine. */
export const inputsPatch = (value: ModelInputs | ""): { imageInput: boolean | undefined; pdfInput: boolean | undefined } =>
  value === "" ? { imageInput: undefined, pdfInput: undefined } : { imageInput: value.startsWith("image"), pdfInput: value.endsWith("pdf") }
