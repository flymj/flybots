// The icons an Agent can be given in this app. A fixed list: the page sends one of these back and the main process stores nothing else,
// so an icon is never markup, a path or a URL. The icon is this app's own (kept in settings.json); VoxLoom does not know it.
export const AGENT_ICONS = [
  "🤖", "🦊", "🐼", "🦉", "🐙", "🐝", "🦄", "🐳",
  "🧠", "✨", "🚀", "🔭", "🧪", "🛠️", "📚", "✍️",
  "🎨", "🎧", "🌱", "☕", "🧭", "💼", "📈", "🏠",
] as const
export type AgentIcon = typeof AGENT_ICONS[number]
export const DEFAULT_AGENT_ICON: AgentIcon = "🤖"
export const isAgentIcon = (value: unknown): value is AgentIcon => typeof value === "string" && (AGENT_ICONS as readonly string[]).includes(value)
/** The key an icon is stored under: the bot and the Agent's reference. */
export const agentIconKey = (botId: string, ref: string): string => `${botId}|${ref}`
