// The Flybots account on this device. The vendored Agent API client runs in the WebView over the same native transport as an A2A peer,
// under one reserved bot id: the server's address and the sign-in are attached natively (ios/App/App/AccountSession.swift), which also
// decides which Agent API routes this page may call.
import { createAgentClient } from "../../vendor/voxloom-agent-client/src/client.ts"
import { AgentApiError } from "../../vendor/voxloom-agent-client/src/errors.ts"
import type { AgentBackend, AgentInfo, RunView } from "../../vendor/voxloom-agent-client/src/types.ts"
import { accountBotId, accountBots, accountSessions } from "../qca-ui/account-runs.ts"
import type { A2aBot, AccountState, AccountView } from "../qca-ui/a2a-model.ts"
import { HOUSE_RULES_LABEL, HOUSE_RULES_NOTE } from "../shared/house-rules.ts"
import { createA2aFetch, type A2aTransportPlugin, type TransportPeer } from "./a2a-transport.ts"

/** A stand-in address: only the native transport knows the real one. */
const ORIGIN = "https://account.invalid"
const PEER: TransportPeer = { id: "account", kind: "account", name: "Flybots account", agentUrl: `${ORIGIN}/api/agent/v1` }
/** Conversations that are busy and get a second look for what they wait on. */
const LOOKUPS = 10

export interface AccountPlugin extends A2aTransportPlugin {
  accountState(): Promise<AccountState>
}

/** A native refusal as the answer it stands for, so the client reports its words and not a lost connection. */
const refused = (code: string, message: string, status: number): Response =>
  new Response(JSON.stringify({ code, message }), { status, headers: { "content-type": "application/json" } })

function accountClient(plugin: AccountPlugin): AgentBackend {
  const send = createA2aFetch(plugin, PEER)
  return createAgentClient({
    origin: ORIGIN, token: "", // attached natively
    fetch: (async (input, init) => {
      try {
        const response = await send(input as string, init)
        return response.status === 401 ? refused("unauthorized", "Your sign-in on this device has ended. Sign in again.", 401) : response
      } catch (error) {
        const { code, message } = error as { code?: unknown; message?: unknown }
        if (init?.signal?.aborted || typeof code !== "string") throw error
        const words = typeof message === "string" && message !== "" ? message : "The server could not be reached."
        if (code === "account_sign_in_required") return refused("unauthorized", words, 401)
        return code === "invalid_request" ? refused(code, words, 400) : refused("unavailable", words, 503)
      }
    }) as typeof fetch,
  })
}

export function mobileAccount(plugin: AccountPlugin): { view(): Promise<AccountView>; backend(botId: string): AgentBackend } {
  const client = accountClient(plugin)
  let known: { bots: A2aBot[]; agents: AgentInfo[] } = { bots: [], agents: [] }
  const as = (state: A2aBot["state"], problem: string): A2aBot[] => known.bots.map(bot => ({ ...bot, state, problem }))
  const ended = (state: AccountState): AccountView => ({ ...state, bots: as("invalid", "Your sign-in on this device has ended. Sign in again to go on.") })
  return {
    async view() {
      const state = await plugin.accountState()
      if (state.state === "signed_out") { known = { bots: [], agents: [] }; return { ...state, bots: [], sessions: [] } }
      if (state.state === "expired") return ended(state)
      try {
        const [listed, conversations] = await Promise.all([client.agents(), client.conversations({ limit: 200 })])
        const bots = accountBots(listed, PEER.agentUrl), shown = new Set(bots.map(bot => bot.id))
        const agents = listed.filter(agent => shown.has(accountBotId(agent)))
        const latest = new Map<string, RunView>()
        await Promise.all(conversations.filter(item => item.busy).slice(0, LOOKUPS).map(async ({ id }) => {
          const run = (await client.conversationRuns(id, { limit: 1 }).catch(() => undefined))?.runs.at(-1)?.run
          if (run !== undefined) latest.set(id, run)
        }))
        known = { bots, agents }
        return { ...state, bots, sessions: accountSessions(agents, conversations, latest) }
      } catch (error) {
        if (error instanceof AgentApiError && error.status === 401) return ended({ ...state, state: "expired" })
        const problem = error instanceof Error ? error.message : "The server could not be reached."
        return { ...state, bots: as("unreachable", problem), problem }
      }
    },
    backend(botId) {
      return {
        ...client,
        agents: async () => known.agents.filter(agent => accountBotId(agent) === botId),
        // The same rules the desktop sends with each run: it is the same agent in the same conversation.
        startRun: input => client.startRun({ ...input, context: [{ kind: "note", label: HOUSE_RULES_LABEL, text: HOUSE_RULES_NOTE }] }),
      }
    },
  }
}
