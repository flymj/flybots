// Which sections of the left rail are folded. Kept in the page's localStorage under one key; reading is defensive and a failed write is not fatal.
export const RAIL_COLLAPSED_KEY = "flybots.rail-collapsed"

export type RailSection = "agents" | "groups"
export type RailCollapsed = { agents?: boolean; groups?: boolean }

const sectionsOf: readonly RailSection[] = ["agents", "groups"]

/** The browser's storage, or null where it is blocked (reading `window.localStorage` itself can throw). */
function browserStorage(): Pick<Storage, "getItem" | "setItem"> | null {
  try { return (globalThis as { window?: { localStorage?: Pick<Storage, "getItem" | "setItem"> } }).window?.localStorage ?? null } catch { return null }
}

/** What is saved: only a JSON object, and only boolean values for known sections; anything else reads as "nothing folded". */
export function readRailCollapsed(storage: Pick<Storage, "getItem"> | null = browserStorage()): RailCollapsed {
  try {
    const saved: unknown = JSON.parse(storage?.getItem(RAIL_COLLAPSED_KEY) ?? "null")
    if (typeof saved !== "object" || saved === null || Array.isArray(saved)) return {}
    const record = saved as Record<string, unknown>
    const out: RailCollapsed = {}
    for (const section of sectionsOf) if (typeof record[section] === "boolean") out[section] = record[section] as boolean
    return out
  } catch { return {} }
}

/** Saves one section's state without disturbing the other's. False when the browser refused (the caller still keeps the state in memory). */
export function writeRailSection(section: RailSection, collapsed: boolean, storage: Pick<Storage, "getItem" | "setItem"> | null = browserStorage()): boolean {
  try {
    if (storage === null) return false
    storage.setItem(RAIL_COLLAPSED_KEY, JSON.stringify({ ...readRailCollapsed(storage), [section]: collapsed }))
    return true
  } catch { return false }
}

export const isCollapsed = (state: RailCollapsed, section: RailSection): boolean => state[section] === true
