// The words and small rules of the models page: one provider with its models, edited in one place.
import type { DeclaredModelCapabilities, ModelChoiceView, ModelContextWindowSource, ProviderView } from "../../shared/model.ts"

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
