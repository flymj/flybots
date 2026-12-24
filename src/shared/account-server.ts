// The address of an account server: the voxloom that other computers sign in to (src/main/account.ts). A password and a sign-in
// go to it, so it is https, or plain http on this computer itself.
export const ACCOUNT_SERVER_HINT = "填写完整地址，例如 https://bots.example.com。只有本机地址可以用 http。"

/** The origin, or null when the text is not one. A missing scheme means https. */
export function parseAccountServer(value: unknown): string | null {
  if (typeof value !== "string" || value.trim() === "" || value.length > 320) return null
  const text = value.trim()
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//iu.test(text) ? text : `https://${text}`)
    if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "" || url.pathname !== "/") return null
    return url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)) ? url.origin : null
  } catch { return null }
}

export const ACCOUNT_USERNAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u
