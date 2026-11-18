/**
 * Whether the built-in input method is on for this window. Unlike Aerie's web build, Flybots
 * has no host forcing the value and ships the IME for every platform: the person's preference
 * decides, and "auto" turns it on everywhere except macOS, which has a system IME the app should
 * not shadow (Windows and Linux get the built-in one by default).
 */
export type BuiltinImePreference = "auto" | "on" | "off"

export const BUILTIN_IME_PREFERENCE_STORAGE_KEY = "flybots.web-ime.enabled.v1"

export type ImePlatformSource = {
  userAgentData?: { platform?: string }
  platform?: string
  userAgent?: string
}

/**
 * The single platform to default mapping: true means the built-in IME is on when nothing else decides.
 * macOS (and iOS) keep their system input method; everything else, including a platform we cannot
 * identify, gets the built-in one.
 */
export function builtinImePlatformDefault(source: ImePlatformSource | undefined = defaultSource()): boolean {
  const userAgent = source?.userAgent ?? ""
  if (/\b(iPhone|iPad|iPod)\b/.test(userAgent)) return false
  const uaDataPlatform = source?.userAgentData?.platform?.trim().toLowerCase()
  if (uaDataPlatform) return !["macos", "ios"].includes(uaDataPlatform)
  const platform = source?.platform?.trim() ?? ""
  if (platform.startsWith("Mac") || ["iPhone", "iPad", "iPod"].includes(platform)) return false
  if (platform.startsWith("Win")) return true
  if (/Macintosh|Mac OS X/.test(userAgent)) return false
  if (/Windows NT/.test(userAgent)) return true
  return true; // X11, Linux, and anything unidentifiable
}

function defaultSource(): ImePlatformSource | undefined {
  try {
    return typeof navigator === "undefined" ? undefined : (navigator as unknown as ImePlatformSource)
  } catch {
    return undefined
  }
}

/** The part of `localStorage` this module uses; named structurally so the tests can load it outside a page. */
type PageStorage = {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem(key: string): void
}

/** The page's storage, or `null` where there is none (blocked site data, or not in a page at all). */
function storage(): PageStorage | null {
  try {
    return (globalThis as { localStorage?: PageStorage | null }).localStorage ?? null
  } catch {
    return null
  }
}

export function parseBuiltinImePreference(raw: string | null): BuiltinImePreference {
  return raw === "on" || raw === "off" ? raw : "auto"
}

/** Storage can be unavailable (blocked site data); the automatic default applies then. */
export function readBuiltinImePreference(): BuiltinImePreference {
  return parseBuiltinImePreference(storage()?.getItem(BUILTIN_IME_PREFERENCE_STORAGE_KEY) ?? null)
}

const listeners = new Set<() => void>()

/** Notified after every write from this page, so the IME applies a settings change immediately. */
export function subscribeBuiltinImePreference(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function writeBuiltinImePreference(preference: BuiltinImePreference): void {
  try {
    const store = storage()
    if (preference === "auto") store?.removeItem(BUILTIN_IME_PREFERENCE_STORAGE_KEY)
    else store?.setItem(BUILTIN_IME_PREFERENCE_STORAGE_KEY, preference)
  } catch {
    // Best effort: the choice simply is not remembered (it still applies to this page).
  }
  for (const listener of [...listeners]) listener()
}

/** The preference when it decides, otherwise the platform default. */
export function resolveBuiltinImeEnabled(options: {
  preference?: BuiltinImePreference
  platform?: ImePlatformSource
} = {}): boolean {
  const preference = options.preference ?? readBuiltinImePreference()
  if (preference === "on") return true
  if (preference === "off") return false
  return builtinImePlatformDefault(options.platform ?? defaultSource())
}
