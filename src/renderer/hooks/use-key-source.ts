import { useCallback, useEffect, useState } from "react"
import type { ProviderView } from "../../shared/model.ts"
import { isCodingPlan, isImageModel, isVoiceModel, keySources, servicesOf } from "../../shared/provider-services.ts"

export interface KeySource {
  /** Null until the configured providers were read. */
  sources: ProviderView[] | null
  /** The provider whose key is used; null: a key of its own. */
  source: ProviderView | null
  /** Models of `source` for this kind, by name; null while they are read. */
  found: string[] | null
  /** There is a coding plan among the providers, whose key is of no use here. */
  codingPlan: boolean
  pick(providerId: string | null): void
}

/** Which configured chat provider's key a new picture or voice provider uses: the first that can, unless another one is picked. */
export function useKeySource(botId: string | null, kind: "image" | "voice"): KeySource {
  const [providers, setProviders] = useState<ProviderView[] | null>(null)
  const [picked, setPicked] = useState<string | null>(null)
  const [found, setFound] = useState<string[] | null>([])

  useEffect(() => {
    setProviders(botId === null ? [] : null)
    if (botId === null) return
    let live = true
    void window.flybots.listProviders(botId).then((r) => {
      if (!live) return
      const all = r.ok && r.value.status === "ok" ? r.value.providers : []
      setProviders(all)
      const sources = keySources(all, kind)
      // A provider's own service surely has the models; another server only may.
      setPicked((sources.find((p) => servicesOf(p)!.official) ?? sources[0])?.providerId ?? null)
    })
    return () => { live = false }
  }, [botId, kind])

  const sources = providers === null ? null : keySources(providers, kind)
  const source = sources?.find((p) => p.providerId === picked) ?? null
  const sourceId = source?.providerId ?? null
  useEffect(() => {
    if (source === null || botId === null) { setFound([]); return }
    const fits = kind === "image" ? isImageModel : isVoiceModel
    if (servicesOf(source)!.official) { setFound([]); return }
    let live = true
    setFound(null)
    void window.flybots.discoverStoredProvider(botId, source.providerId).then((r) => {
      if (live) setFound([...new Set([...source.models, ...(r.ok && r.value.status === "listed" ? r.value.models : [])])].filter(fits))
    })
    return () => { live = false }
  }, [botId, kind, sourceId])

  return { sources, source, found, codingPlan: providers?.some(isCodingPlan) ?? false, pick: useCallback((id) => setPicked(id), []) }
}
