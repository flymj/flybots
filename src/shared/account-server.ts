// The address of an account server: the voxloom that other computers sign in to (src/main/account.ts). A password and a sign-in
// go to it, so it is https, or plain http on this computer itself or in the internal network, where there may be no certificate to have.
export const ACCOUNT_SERVER_HINT = "填写完整地址，例如 https://bots.example.com，或局域网地址 http://192.168.1.20:47825。公网地址必须用 https。"
/** Where a voxloom's account server listens unless it was told otherwise. */
const DEFAULT_PORT = 47_825

/** The same rule as voxloom's `src/account-server/lan.ts`. 11/8, 30/8 and 33/8 are not on the internet; companies use them for their own machines. */
function isLanHost(host: string): boolean {
  const v4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/u.exec(host)
  if (v4 !== null) {
    const a = Number(v4[1]), b = Number(v4[2])
    return a === 10 || a === 11 || a === 30 || a === 33 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127)
  }
  if (host.startsWith("[")) return /^\[f[cd][0-9a-f]{2}:/u.test(host)
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9-]+)*$/u.test(host) && (!host.includes(".") || /\.(local|lan|internal|home\.arpa)$/u.test(host))
}

/** The origin, or null when the text is not one. Without a scheme, a numeric address of the internal network means http (and the usual port), anything else https. */
export function parseAccountServer(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "" || value.length > 320) return null
  const text = value.trim()
  try {
    const typed = /^[a-z][a-z0-9+.-]*:\/\//iu.test(text)
    let url = new URL(typed ? text : `https://${text}`)
    if (!typed && /^[\d.]+$|^\[/u.test(url.hostname) && isLanHost(url.hostname)) {
      url = new URL(`http://${text}`)
      if (!/:\d+\/?$/u.test(text)) url.port = String(DEFAULT_PORT)
    }
    if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "" || url.pathname !== "/") return null
    return url.protocol === "https:" || (url.protocol === "http:" && (["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) || isLanHost(url.hostname))) ? url.origin : null
  } catch { return null }
}

export const ACCOUNT_USERNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u
