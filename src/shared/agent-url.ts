// The rule for the address of a user-added A2A bot. The address is a remote endpoint the user typed, and the bot's key
// is sent to it, so the app is strict about the transport and permissive about the destination:
//  - `https:` always; `http:` only for a loopback host (localhost, 127.0.0.0/8, [::1]) so a bot on this machine works;
//  - no credentials in the address (the key has its own field and its own header), no query and no fragment (the card
//    is read from `<address>/.well-known/agent-card.json`, which a query would break);
//  - a private-network address (10.x, 192.168.x, an intranet name) IS accepted over https: that is the user's own
//    choice of where their bot lives, and https still protects the key on the way. Nothing is resolved here.
// Pure and free of Node/DOM APIs besides `URL`: it is used by the IPC validators, the settings reader and the form.
export const AGENT_URL_MAX = 2_048

/** Electron 28 on CentOS 7 has the URL constructor but lacks URL.parse. */
export function parseAbsoluteUrl(value: string): URL | null {
  try { return new URL(value) } catch { return null }
}

export const isQoderApiHost = (host: string | undefined): boolean => host === "api.qoder.com" || host === "api.qoder.com.cn"

/** Qoder Forward PAT cards require one public identity selector, including on subsequent RPCs. */
export function isQcaCard(url: URL): boolean {
  return url.protocol === "https:" && isQoderApiHost(url.host)
    && /^\/api\/v1\/forward\/templates\/tmpl_[\w-]+\/a2a\/agent-card\.json$/u.test(url.pathname)
    && /^\?identity_id=idn_[\w-]+$/u.test(url.search) && !url.hash && !url.username && !url.password
}

/** Public identifiers shared by template setup, the outbound queue and native consent. */
export function qcaCardIdentity(card: URL) {
  if (!isQcaCard(card)) return null
  return { region: card.hostname === "api.qoder.com.cn" ? "cn" as const : "global" as const,
    templateId: card.pathname.split("/")[5]!, identityId: card.searchParams.get("identity_id")! }
}

export type AgentUrlCheck = { ok: true; url: string; host: string } | { ok: false; message: string }

const isLoopbackHost = (hostname: string): boolean => {
  if (hostname === "localhost" || hostname === "[::1]") return true
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/u.test(hostname)
}

export function checkAgentUrl(raw: unknown): AgentUrlCheck {
  if (typeof raw !== "string") return { ok: false, message: "The agent address must be text." }
  const value = raw.trim()
  if (value === "") return { ok: false, message: "Enter the agent's address." }
  if (value.length > AGENT_URL_MAX) return { ok: false, message: `The address is too long (at most ${AGENT_URL_MAX} characters).` }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000- \u007f]/u.test(value)) return { ok: false, message: "The address must not contain spaces or control characters." }
  const url = parseAbsoluteUrl(value)
  if (!url) return { ok: false, message: "This is not a valid address. Use the form https://host/path." }
  if (url.username !== "" || url.password !== "") return { ok: false, message: "Do not put a user name or password in the address; use the key field." }
  if (url.protocol === "http:") {
    if (!isLoopbackHost(url.hostname)) return { ok: false, message: "Only https addresses are accepted (http is allowed only for this machine: localhost or 127.0.0.1)." }
  } else if (url.protocol !== "https:") {
    return { ok: false, message: "Only https addresses are accepted." }
  }
  if (url.hostname === "") return { ok: false, message: "The address has no host." }
  if ((url.search !== "" || url.hash !== "") && !isQcaCard(url)) return { ok: false, message: "The address must not contain a query or a fragment." }
  return { ok: true, url: url.href.replace(/\/+$/u, ""), host: url.host }
}
