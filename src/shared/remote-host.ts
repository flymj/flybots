// The rule for the remote server the user names in Settings. It is handed to `ssh` as its destination argument, so it
// is `[user@]host` (a host name, an address or an alias from ~/.ssh/config) and nothing else: it can never start with
// `-` (an ssh option) or carry a space, a quote or a shell character. A port or a jump host belongs in ~/.ssh/config.
export const REMOTE_HOST = /^(?:[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}@)?[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/u

export const REMOTE_HOST_HINT = "Give the server as you would to ssh: a host name or user@host (a port or a jump host goes in ~/.ssh/config)."

/** The trimmed destination, or null when it is not one. */
export function parseRemoteHost(value: unknown): string | null {
  if (typeof value !== "string") return null
  const trimmed = value.trim()
  return REMOTE_HOST.test(trimmed) ? trimmed : null
}
