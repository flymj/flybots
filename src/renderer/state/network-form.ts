// The forms of 分享与网络: what is typed, the same checks the main process makes, and the state of the listener in words.
import { checkA2aHost, checkA2aPort, checkP2pRelayCertPin, checkP2pRelayUrl, checkProxySettings, MAX_A2A_PORT, MIN_A2A_PORT } from "../../shared/network-settings.ts"
import type { A2aSharingView, P2pRelayView, ProxyMode, ProxySettings } from "../../shared/model.ts"

type Checked<T> = { ok: true; value: T } | { ok: false; message: string }
const refused = (message: string): { ok: false; message: string } => ({ ok: false, message })

export const CUSTOM_HOST = "__custom__"
export interface LanForm { enabled: boolean; host: string; custom: string; port: string }
export interface ProxyForm { mode: ProxyMode; http: string; https: string; bypass: string }
export interface RelayForm { enabled: boolean; url: string; pin: string }

export const same = <T extends object>(a: T, b: T): boolean => (Object.keys(a) as Array<keyof T>).every((key) => a[key] === b[key])

export function lanForm(view: A2aSharingView | undefined): LanForm {
  const host = view?.host ?? ""
  // An address no interface has now stays chosen: it comes back with its network.
  return { enabled: view?.enabled ?? false, host, custom: "", port: view?.port == null ? "" : String(view.port) }
}
export function checkLan(form: LanForm): Checked<{ enabled: boolean; host: string | null; port: number | null }> {
  const typed = (form.host === CUSTOM_HOST ? form.custom : form.host).trim()
  if (form.host === CUSTOM_HOST && typed === "") return refused("请填写监听地址，或者改回自动选择。")
  const host = checkA2aHost(typed === "" ? null : typed)
  if (!host.ok) return refused("地址要填这台电脑在局域网里的 IPv4 或主机名，不带 http:// 和端口。")
  const port = checkA2aPort(form.port.trim() === "" ? null : /^\d+$/u.test(form.port.trim()) ? Number(form.port) : NaN)
  if (!port.ok) return refused(`端口要填 ${MIN_A2A_PORT} 到 ${MAX_A2A_PORT} 之间的整数。`)
  return { ok: true, value: { enabled: form.enabled, host: host.value ?? null, port: port.value ?? null } }
}

export function proxyForm(view: ProxySettings | undefined): ProxyForm {
  return { mode: view?.mode ?? "system", http: view?.httpProxy ?? "", https: view?.httpsProxy ?? "", bypass: view?.noProxy ?? "" }
}
export function checkProxy(form: ProxyForm): Checked<ProxySettings> {
  const [http, https, bypass] = [form.http.trim(), form.https.trim(), form.bypass.trim()]
  if (form.mode !== "manual") return { ok: true, value: { mode: form.mode } }
  const checked = checkProxySettings({ mode: form.mode, ...(http && { httpProxy: http }), ...(https && { httpsProxy: https }), ...(bypass && { noProxy: bypass }) })
  return checked.ok ? checked : refused("代理地址要以 http:// 或 https:// 开头，里面不能带用户名、密码和空格。")
}

export function relayForm(view: P2pRelayView | undefined): RelayForm {
  return { enabled: view?.enabled ?? false, url: view?.mode === "local" && !view.enabled ? "" : (view?.url ?? ""), pin: view?.certPin ?? "" }
}
export function checkRelay(form: RelayForm): Checked<{ enabled: boolean; url: string | null; certPin: string | null }> {
  const raw = form.url.trim()
  if (raw === "") {
    return { ok: true, value: { enabled: false, url: null, certPin: null } }
  }
  const normalizedInput = /^[a-z][a-z0-9+.-]*:\/\//iu.test(raw) ? raw : `http://${raw}`
  const url = checkP2pRelayUrl(normalizedInput)
  if (!url.ok) return refused("请输入有效的 IP 或域名（支持 http://、https://，不能带用户名、密码、路径或参数）。")
  const pin = checkP2pRelayCertPin(form.pin.trim() || null)
  if (!pin.ok) return refused("证书指纹是 64 位的 SHA-256 十六进制字符。")
  return { ok: true, value: { enabled: true, url: url.value ?? null, certPin: pin.value ?? null } }
}

/** What the engine is doing now; `restart` when it still runs on the settings from before. */
export interface LiveState { text: string; restart: boolean }
export function lanState(view: A2aSharingView): LiveState {
  if (!view.enabled) return view.activePort === null ? { text: "未开启", restart: false } : { text: "重启后关闭", restart: true }
  switch (view.discovery) {
    case "active": return { text: "已开启，附近的设备能自动发现", restart: false }
    case "offline": return { text: "等待连接局域网，连上后自动恢复", restart: false }
    case "unavailable": return { text: "已开启，但自动发现不可用。请允许 Flybots 访问本地网络，或重新分享当前地址", restart: false }
    case "off": return { text: "监听还没有就绪", restart: false }
    default: return view.activePort === null ? { text: "重启后开启", restart: true } : { text: `已开启，端口 ${view.activePort}`, restart: false }
  }
}
export function relayState(view: P2pRelayView | undefined): LiveState {
  if (view?.enabled && view.mode === "local") return { text: "重启后生效", restart: true }
  if (!view?.enabled && view?.mode === "external") return { text: "重启后切换为本机中转", restart: true }
  if (view?.mode === "local") return { text: view.url ? `本机中转（已自动开启）：${view.url}` : "本机中转（已自动开启）", restart: false }
  if (view?.connected) return { text: "已连接", restart: false }
  if (view?.configured) return { text: "正在重连", restart: false }
  return view?.enabled ? { text: "重启后生效", restart: true } : { text: "默认使用本机中转", restart: false }
}
