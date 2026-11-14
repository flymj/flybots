// A global shortcut as Electron spells it ("CommandOrControl+Shift+Space"). Validation here keeps a typo from ever
// reaching `globalShortcut.register`, and gives the Settings view a precise message. Pure.
export const DEFAULT_SHORTCUT = "CommandOrControl+Shift+Space"

const MODIFIERS = new Set(["command", "cmd", "control", "ctrl", "commandorcontrol", "cmdorctrl", "alt", "option", "altgr", "shift", "super", "meta"])
const NAMED_KEYS = new Set([
  "space", "tab", "capslock", "numlock", "scrolllock", "backspace", "delete", "insert", "return", "enter", "up", "down", "left", "right",
  "home", "end", "pageup", "pagedown", "escape", "esc", "plus",
])
const isKey = (token: string): boolean => /^[a-z0-9]$/iu.test(token) || /^f([1-9]|1\d|2[0-4])$/iu.test(token) || NAMED_KEYS.has(token.toLowerCase()) || /^[`=[\]\\;',./-]$/u.test(token)

export type AcceleratorCheck = { ok: true; accelerator: string } | { ok: false; message: string }

export function checkAccelerator(raw: unknown): AcceleratorCheck {
  if (typeof raw !== "string") return { ok: false, message: "The shortcut must be text." }
  const value = raw.trim()
  if (value.length > 64) return { ok: false, message: "The shortcut is too long." }
  const tokens = value.split("+").map((token) => token.trim())
  if (tokens.length < 2 || tokens.some((token) => token === "")) return { ok: false, message: "Write the shortcut as modifiers and a key joined by +, for example CommandOrControl+Shift+Space." }
  const key = tokens[tokens.length - 1]!
  const modifiers = tokens.slice(0, -1)
  if (!modifiers.every((token) => MODIFIERS.has(token.toLowerCase()))) return { ok: false, message: "Unknown modifier. Use Command, Control, CommandOrControl, Alt, Option, Shift or Super." }
  if (new Set(modifiers.map((token) => token.toLowerCase())).size !== modifiers.length) return { ok: false, message: "A modifier is repeated." }
  if (!isKey(key)) return { ok: false, message: `"${key.slice(0, 20)}" is not a key the system accepts here (a letter, digit, F1-F24 or a named key such as Space).` }
  return { ok: true, accelerator: tokens.join("+") }
}
