export const ACP_PRESET_IDS = ["qodercli", "qoderclicn", "aerie", "opencode", "codex"] as const
export type AcpPresetId = typeof ACP_PRESET_IDS[number]
export const isAcpPresetId = (value: unknown): value is AcpPresetId => (ACP_PRESET_IDS as readonly unknown[]).includes(value)

export const ACP_PRESET_LABELS: Record<AcpPresetId, string> = {
  qodercli: "Qoder CLI",
  qoderclicn: "Qoder CLI (China)",
  aerie: "Aerie",
  opencode: "OpenCode",
  codex: "Codex",
}

export function checkAcpCommand(raw: unknown): { ok: true; value?: string } | { ok: false; message: string } {
  if (raw === undefined) return { ok: true }
  if (typeof raw !== "string" || raw.length > 512) return { ok: false, message: "The command is too long (at most 512 characters)." }
  const value = raw.trim()
  if (value === "") return { ok: true }
  if (/[\u0000-\u001f\u007f]/u.test(value)) return { ok: false, message: "The command contains control characters." }
  if (!/^[A-Za-z0-9._\-/]+$/u.test(value)) return { ok: false, message: "The command is a program name or an absolute path, without spaces or shell characters." }
  if (value.startsWith("/") && (value.split("/").includes("..") || value.endsWith("/"))) return { ok: false, message: "The command must name a program file." }
  return { ok: true, value }
}