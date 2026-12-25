// A sign-in code: signs one more computer or phone in to an account, without an address, a username or a password. The engine that keeps
// the account makes it (voxloom `src/account-server/codes.ts`) and it says where to sign in. For a plain http address of the internal network
// on the usual port it is 16 characters (IPv4 address, secret and check byte in Crockford's base32), else `https://HOST/#SECRET`. The phone
// reads the same two forms (ios/App/App/AccountSession.swift).
//
// The code works once and for ten minutes. It is the one credential the page shows and takes: a person has to read or type it. What it is
// exchanged for, this computer's own sign-in, stays in the main process like any other (account.ts).
import { createHash } from "node:crypto"
import { networkInterfaces } from "node:os"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { parseAccountServer } from "../shared/account-server.ts"
import type { SignInCodeState, SignInCodeView } from "../shared/model.ts"
import { shareQrPixels } from "./a2a-transfer.ts"
import type { AccountHost } from "./account-host.ts"
import type { AccountService } from "./account.ts"

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

/** Where a code signs in and its secret, or null when the text is not one. Case, spaces and dashes do not matter, and O, I and L are read as the digits they look like. */
export function parseSignInCode(text: string): { origin: string; secret: string } | null {
  const plain = text.replace(/\s+/gu, "")
  const symbols = (value: string): string => value.replaceAll("-", "").toUpperCase().replaceAll("O", "0").replace(/[IL]/gu, "1")
  const valid = (value: string, length: number): boolean => value.length === length && [...value].every((symbol) => ALPHABET.includes(symbol))
  const hash = plain.indexOf("#")
  if (hash >= 0) {
    const origin = parseAccountServer(plain.slice(0, hash)), secret = symbols(plain.slice(hash + 1))
    return origin !== null && valid(secret, 8) ? { origin, secret } : null
  }
  const code = symbols(plain)
  if (!valid(code, 16)) return null
  const number = [...code].reduce((sum, symbol) => sum * 32n + BigInt(ALPHABET.indexOf(symbol)), 0n)
  const bytes = Buffer.from(number.toString(16).padStart(20, "0"), "hex"), body = bytes.subarray(0, 9)
  if (createHash("sha256").update("flybots-sign-in-v1:").update(body).digest()[0] !== bytes[9]) return null
  const origin = parseAccountServer([...body.subarray(0, 4)].join("."))
  // Without a scheme only an address of the internal network means plain http; a code never names another one.
  if (origin?.startsWith("http:") !== true) return null
  // The secret is the 40 bits before the check byte.
  return { origin, secret: Array.from({ length: 8 }, (_, index) => ALPHABET[Number((number >> BigInt(8 + 35 - 5 * index)) & 31n)]).join("") }
}

/** Whether an address is one this computer has now. A name or an https address says nothing about that. */
export function addressMoved(origin: string, addresses: readonly string[] = Object.values(networkInterfaces()).flatMap((all) => all ?? []).map(({ address }) => address)): boolean {
  const { protocol, hostname } = new URL(origin)
  return protocol === "http:" && /^\d+(?:\.\d+){3}$/u.test(hostname) && !addresses.includes(hostname)
}

export interface SignInCodesDeps {
  account: Pick<AccountService, "current" | "newCode">
  host: Pick<AccountHost, "read" | "open" | "newCode">
  fetch?: typeof fetch
}

/** Makes the codes the page shows: of the account this computer is signed in to, else of the one it keeps. */
export class SignInCodes {
  readonly #deps: SignInCodesDeps
  /** Where to ask about the code that is shown, and its id. */
  #shown: { origin: string; id: string } | null = null

  constructor(deps: SignInCodesDeps) { this.#deps = deps }

  async create(): Promise<SignInCodeView> {
    const { account, host } = this.#deps
    let made: Record<string, unknown>, origin: string
    if (account.current !== undefined) {
      made = await account.newCode()
      origin = account.current.record.origin
    } else {
      let view = await host.read()
      if (view.origin === null) {
        if (view.suggested === undefined) throw new AgentApiError("unavailable", "这台电脑没有连上局域网，其他设备找不到它。连上网络后再试。", 0)
        view = await host.open(view.suggested)
      }
      if (view.restartNeeded === true) throw new AgentApiError("unavailable", "当前引擎不是由 Flybots 启动的，请重新启动它，再显示登录码。", 0)
      if (view.notListening === true) throw new AgentApiError("unavailable", `登录服务没有启动：本机的 ${view.port} 端口被别的程序占用了。关掉那个程序，再重新打开 Flybots。`, 0)
      made = await host.newCode()
      origin = `http://127.0.0.1:${view.port}`
    }
    const { id, code, expiresAt } = made
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/u.test(id) || typeof code !== "string" || code.length > 400 || parseSignInCode(code) === null || typeof expiresAt !== "number") throw new AgentApiError("unavailable", "引擎给出的登录码无法识别，请更新 Flybots 后再试。", 0)
    this.#shown = { origin, id }
    const qrPixels = shareQrPixels(code)
    return { code, expiresAt, ...(qrPixels === null ? {} : { qrPixels }) }
  }

  /** Whether the code that is shown was used. A server that does not answer says nothing about it. */
  async state(): Promise<SignInCodeState> {
    const shown = this.#shown
    if (shown === null) return { state: "ended" }
    try {
      const response = await (this.#deps.fetch ?? fetch)(`${shown.origin}/api/auth/v1/codes/${shown.id}`, { redirect: "error", signal: AbortSignal.timeout(5_000) })
      const body = await response.json() as { state?: unknown; computer?: unknown }
      if (response.ok && body.state === "used") return { state: "used", computer: typeof body.computer === "string" ? body.computer.slice(0, 80) : "" }
      if (response.ok && body.state === "ended") return { state: "ended" }
    } catch { /* asked again */ }
    return { state: "open" }
  }
}
