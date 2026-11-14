// The local VoxLoom listens on loopback only. Both the endpoint it reports and the key we send to it are checked
// against that, so a doctored discovery file or CLI output cannot make the app send a key to another host.
export function isLoopbackOrigin(value: unknown): value is string {
  if (typeof value !== "string") return false
  try {
    const url = new URL(value)
    const host = url.hostname
    return url.protocol === "http:" && url.username === "" && url.password === "" && (host === "127.0.0.1" || host === "localhost" || host === "[::1]")
  } catch { return false }
}

/** Removes anything that looks like a credential from text that may reach a message or a log. */
export function redact(text: string): string {
  return text.replace(/[A-Za-z0-9_-]{24,}/gu, "[redacted]")
}

/** The last non-empty line of a stream, trimmed, bounded and redacted: enough to say why a child failed. */
export function lastLine(text: string, max = 300): string {
  const line = text.split(/\r?\n/u).map((part) => part.trim()).filter(Boolean).at(-1) ?? ""
  return redact(line.length > max ? `${line.slice(0, max)}…` : line)
}
