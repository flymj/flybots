// The icons an Agent can be given in this app. A fixed list: the page sends one of these back and the main process stores nothing else,
// so an icon is never markup, a path or a URL. The icon is this app's own (kept in settings.json); VoxLoom does not know it.
const LEGACY_ICONS = [
  "🤖", "🦊", "🐼", "🦉", "🐙", "🐝", "🦄", "🐳",
  "🧠", "✨", "🚀", "🔭", "🧪", "🛠️", "📚", "✍️",
  "🎨", "🎧", "🌱", "☕", "🧭", "💼", "📈", "🏠",
] as const
export const AGENT_ICONS = [
  "indigo-orbit", "mint-kite", "amber-beacon", "violet-prism",
  "coral-signal", "cyan-petal", "jade-orbit", "rose-kite",
  "lilac-beacon", "lime-prism", "sky-signal", "peach-petal",
] as const
export type BuiltinAgentIcon = typeof AGENT_ICONS[number]
export type AgentIcon = BuiltinAgentIcon | typeof LEGACY_ICONS[number]
export const DEFAULT_AGENT_ICON = "🤖" satisfies AgentIcon
const isBuiltin = (value: unknown): value is BuiltinAgentIcon => typeof value === "string" && (AGENT_ICONS as readonly string[]).includes(value)
export const isAgentIcon = (value: unknown): value is AgentIcon => isBuiltin(value) || (LEGACY_ICONS as readonly unknown[]).includes(value)

export function builtinAgentIcon(value: unknown, seed: string): BuiltinAgentIcon {
  if (isBuiltin(value)) return value
  const legacy = (LEGACY_ICONS as readonly unknown[]).indexOf(value)
  if (legacy > 0) return AGENT_ICONS[legacy % AGENT_ICONS.length]!
  let hash = 2166136261
  for (const character of seed) hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619)
  return AGENT_ICONS[(hash >>> 0) % AGENT_ICONS.length]!
}
/** The key an icon is stored under: the bot and the Agent's reference. */
export const agentIconKey = (botId: string, ref: string): string => `${botId}|${ref}`
