// This computer as the account server the person's other computers sign in to. The engine does it (`voxloom account-server`); this
// runs that command on the engine Flybots uses, after a native confirmation, and starts the engine again so that it applies.
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/index.ts"
import { parseAccountServer } from "../shared/account-server.ts"
import type { AccountHostView, SecureOpenOutcome } from "../shared/model.ts"
import type { DesktopHooks } from "./desktop.ts"
import { primaryLan } from "./a2a-lan.ts"
import { addressMoved } from "./sign-in-code.ts"
import { engineCommand } from "./engine-command.ts"
import type { Spawn } from "./remote.ts"
import type { SecureInput } from "./secure-input.ts"
import type { SidecarManager } from "./sidecar.ts"

export interface AccountHostDeps {
  sidecar: Pick<SidecarManager, "cliCommand" | "childEnv" | "hasChild">
  desktop: Pick<DesktopHooks, "confirmAccountServer">
  secure: SecureInput
  restart(): Promise<void>
  spawn?: Spawn
  /** Tests: the address of this computer. */
  lan?: typeof primaryLan
  /** Tests: the addresses this computer has. */
  addresses?: () => string[]
  /** Tests: how often to ask the restarted engine, twice a second. */
  settleTries?: number
}

export class AccountHost {
  readonly #deps: AccountHostDeps
  constructor(deps: AccountHostDeps) { this.#deps = deps }

  /** `voxloom account-server <words> --json`. */
  #run(words: readonly string[], input = ""): Promise<Record<string, unknown>> {
    const { sidecar, spawn } = this.#deps
    return engineCommand({ sidecar, failure: "引擎没有完成这个设置", ...(spawn === undefined ? {} : { spawn }) }, ["account-server", ...words], input)
  }

  #view(raw: Record<string, unknown>): AccountHostView {
    const origin = raw.open === true ? parseAccountServer(raw.publicOrigin) : null
    const { username } = raw, port = typeof raw.port === "number" ? raw.port : 47_825
    const away = origin !== null && addressMoved(origin, this.#deps.addresses?.())
    const lan = origin === null || away ? (this.#deps.lan ?? primaryLan)() : null, suggested = lan === null ? null : parseAccountServer(`http://${lan.address}:${port}`)
    return { origin, port, ...(suggested === null ? {} : { suggested, ...(away ? { moved: true as const } : {}) }), ...(typeof username === "string" ? { username } : {}), ...(origin !== null && raw.listening === false ? { notListening: true as const } : {}), ...(origin !== null && raw.registration === "closed" ? { noNewAccounts: true as const } : {}) }
  }

  async read(): Promise<AccountHostView> { return this.#view(await this.#run(["status"])) }

  async open(origin: string): Promise<AccountHostView> {
    if (!(await (this.#deps.desktop.confirmAccountServer?.({ origin }) ?? false))) throw new AgentApiError("not_granted", "没有确认，所以什么都没有改变。", 0)
    return await this.#apply(["open", "--origin", origin, "--registration", "code"])
  }

  /** A code for this computer's own account. */
  async newCode(): Promise<Record<string, unknown>> { return await this.#run(["code"]) }

  async close(): Promise<AccountHostView> { return await this.#apply(["close"]) }

  async #apply(words: readonly string[]): Promise<AccountHostView> {
    const view = this.#view(await this.#run(words))
    // An engine that Flybots did not start is not Flybots' to restart.
    if (!this.#deps.sidecar.hasChild) return { ...view, restartNeeded: true }
    await this.#deps.restart()
    if (view.origin === null) return view
    // The engine answers `listening` once it is up. An older engine never does; then what it was told stands.
    for (let left = this.#deps.settleTries ?? 20; left > 0; left -= 1) {
      const raw = await this.#run(["status"]).catch(() => null)
      if (typeof raw?.listening === "boolean") return this.#view(raw)
      await new Promise((resolve) => setTimeout(resolve, 500))
    }
    return view
  }

  async password(): Promise<SecureOpenOutcome> {
    const { username } = await this.read()
    if (username === undefined) throw new AgentApiError("unavailable", "这台电脑上的引擎还没有准备好，请稍后再试。", 0)
    return this.#deps.secure.openPassword({
      id: "account-host", done: "密码已设置。", summary: `为账号 ${username} 设置登录密码。其他电脑用它登录这台电脑；已经登录的电脑需要重新登录。`,
      fields: [{ name: "password", label: "新密码（10 到 256 个字符）" }, { name: "again", label: "再输入一次" }],
      submit: async ({ password, again }) => {
        if (password !== again) throw new AgentApiError("invalid_request", "两次输入的密码不一样。", 0)
        if (password!.length < 10 || password!.length > 256 || /[\r\n]/u.test(password!)) throw new AgentApiError("invalid_request", "密码需要 10 到 256 个字符。", 0)
        await this.#run(["password", "--username", username, "--password-stdin"], `${password}\n`)
      },
    })
  }
}
