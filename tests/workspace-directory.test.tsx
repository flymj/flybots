import { describe, expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { A2aImportDialog, A2aInspector } from "../src/qca-ui/A2aConnection.tsx"
import { BotList } from "../src/qca-ui/BotList.tsx"
import { ConversationView } from "../src/qca-ui/ConversationView.tsx"
import { WorkspaceHome } from "../src/qca-ui/WorkspaceHome.tsx"
import { conversationRows, hasUnsentWork, matchingChats, type DirectoryTab } from "../src/qca-ui/directory.ts"
import type { QcaBot, QcaSession } from "../src/qca-ui/model.ts"
import {
  a2aBotView, visibleBotRows, workspaceInitial, workspaceReducer,
  type ConversationEntry, type WorkspaceApi, type WorkspaceState,
} from "../src/qca-ui/useQcaWorkspace.ts"

const noop = () => {}
const bot: QcaBot = {
  id: "qca-atlas", name: "Atlas", description: "Research", region: "global",
  identityId: "idn_a", templateId: "tpl_a", accent: "#1971c2",
}
const latest: QcaSession = {
  id: "sess_new", botId: bot.id, title: "Release plan", preview: "Ready for launch",
  status: "idle", outcome: "complete", updatedAt: 9000,
}
const older: QcaSession = {
  ...latest, id: "sess_old", title: "Quarterly research", preview: "Choose a dataset",
  outcome: "waiting", updatedAt: 1000,
}
const peer = { id: "a2a-demo", name: "Peer", kind: "a2a" as const, state: "ready" as const,
  streaming: true, host: "peer.example", agentUrl: "https://peer.example/agent", description: "" }

function workspace(rows: QcaSession[] = [latest, older]): WorkspaceState {
  return {
    ...workspaceInitial(390),
    credentials: { global: { region: "global", state: "connected" } },
    catalog: { load: "ready", view: { region: "global", bots: [bot], identities: [], environments: [], fetchedAt: 500 } },
    sessionsByBot: { [bot.id]: { load: "ready", rows } },
  }
}

// A bot's name or latest preview can miss the query while an older chat matches.
const chats = (state: WorkspaceState) => conversationRows(state, visibleBotRows({ ...state, search: "" }))
const list = (state: WorkspaceState, tab: DirectoryTab = "bots") => renderToStaticMarkup(
  <BotList state={state} rows={visibleBotRows(state)} tab={tab} onTab={noop} chats={chats(state)}
    onOpenChat={noop} onSelect={noop} onSearch={noop} onNewBot={noop} onAccount={noop} onRetry={noop} onImportA2a={noop} />,
)
function api(state: WorkspaceState): WorkspaceApi {
  return {
    state, dispatch: noop, refreshCatalog: noop, reloadSessions: noop, send: noop, confirm: noop,
    cancel: noop, createSession: noop, createBot: noop, connect: noop, disconnect: noop,
    reloadCredentials: noop, registerNotifications: noop, unregisterNotifications: noop, a2aReply: noop,
  }
}
function home(state: WorkspaceState) {
  return renderToStaticMarkup(<WorkspaceHome api={api(state)} chats={chats(state)} onOpenChat={noop} onOpenLocal={noop} />)
}
function chat(state: WorkspaceState) {
  const isPeer = state.selectedBotId === peer.id
  return renderToStaticMarkup(<ConversationView api={api(state)} bot={isPeer ? a2aBotView(peer) : bot}
    a2a={isPeer ? peer : undefined} layout="phone" onBack={noop} onToggleInspector={noop} />)
}

describe("shared conversation directory", () => {
  test("a multi-word search reaches the exact older conversation even with no matching bot row", () => {
    const state = { ...workspace(), search: " DATASET   atLas quarterly " }
    expect(visibleBotRows(state)).toHaveLength(0)
    const results = matchingChats(chats(state), state.search)
    expect(results.map(row => row.session.id)).toEqual([older.id])
    expect(matchingChats(chats(state), "dataset launch")).toHaveLength(0)
    const html = list(state)
    expect(html).toContain(older.title)
    expect(html).not.toContain(latest.title)
    expect(html).not.toContain("No matches")
    const { session } = results[0]!
    const opened = workspaceReducer(state, { type: "openConversation", botId: session.botId, sessionId: session.id })
    expect(opened).toMatchObject({ phoneScreen: "chat", selectedBotId: bot.id, selectedSessionId: older.id })
    expect(list(workspaceReducer(opened, { type: "back" }))).toContain('aria-current="true"')
  })

  test("recency is deterministic, excludes foreign owners and mismatched rows, and keeps A2A across regions", () => {
    const cn = { ...bot, id: "qca-cn", name: "China", region: "cn" as const }
    const state = workspaceReducer(workspace(), { type: "a2aBots", bots: [peer] })
    const owners = [...visibleBotRows(state), { bot: cn }]
    state.sessionsByBot[cn.id] = { load: "ready", rows: [
      { ...latest, id: "sess_z", botId: cn.id }, { ...older, id: "sess_wrong", botId: bot.id },
    ] }
    state.sessionsByBot[peer.id] = { load: "ready", rows: [{ ...latest, id: "sess_a", botId: peer.id }] }
    state.sessionsByBot.hidden = { load: "ready", rows: [{ ...latest, id: "sess_hidden", botId: "hidden" }] }
    expect(conversationRows(state, owners).map(row => row.session.id)).toEqual(["sess_a", latest.id, older.id])
    expect(conversationRows({ ...state, region: "cn" }, owners).map(row => row.session.id)).toEqual(["sess_a", "sess_z"])
  })

  test("Waiting counts individual chats and still finds an older decision under a completed bot", () => {
    const state = workspace([latest, { ...latest, id: "sess_working", title: "Running task", outcome: "running" }, older])
    const html = list(state, "waiting")
    expect(html).toContain('aria-pressed="true">Waiting<span>1</span>')
    expect(html).toContain('aria-label="Needs your decision"')
    expect(html).toContain(older.title)
    expect(html).not.toContain(latest.title)
    expect(html).not.toContain("Running task")
    expect(list({ ...state, search: "launch" }, "waiting")).toContain("Clear search")
    expect(list(workspace([latest]), "waiting")).toContain("No chats are waiting for you.")
  })

  test("desktop home prioritizes decisions without repeating them under Recent", () => {
    const html = home(workspace())
    expect(html).toContain("Waiting for you")
    expect(html).toContain("Recent")
    expect(html).toContain(latest.title)
    expect(html.split(older.title)).toHaveLength(2)
    expect(html.indexOf(older.title)).toBeLessThan(html.indexOf("Recent"))
    expect(html.indexOf("Recent")).toBeLessThan(html.indexOf(latest.title))
    expect(html).toContain("Local agents")
    expect(html).toContain("New bot")
  })

  test("desktop home keeps a draft and search, with no chat selected until the user returns", () => {
    const opened = workspaceReducer({ ...workspace(), width: 1200, search: "quarterly" },
      { type: "openConversation", botId: bot.id, sessionId: older.id })
    const edited = workspaceReducer(opened, { type: "draft", sessionId: older.id, text: "unfinished" })
    const landing = workspaceReducer(edited, { type: "home" })
    expect(landing.selectedBotId).toBeUndefined()
    expect(landing.selectedSessionId).toBeUndefined()
    expect(landing.search).toBe("quarterly")
    expect(landing.drafts[older.id]).toBe("unfinished")
    expect(home(landing)).toContain("Draft")
    expect(home(landing)).not.toContain("unfinished")
  })

  test("the compact desktop home keeps the full waiting queue reachable through the tab", () => {
    const waiting = [1, 2, 3, 4].map(n => ({ ...older, id: `sess_${n}`, title: `Decision ${n}`, updatedAt: n }))
    const state = workspace([latest, ...waiting])
    const html = home(state)
    expect(html).toContain("Decision 4")
    expect(html).not.toContain("Decision 1")
    expect(html).toContain(latest.title)
    const full = list(state, "waiting")
    for (const row of waiting) expect(full).toContain(row.title)
  })

  test("partial failures keep cached results and offer recovery instead of an empty directory", () => {
    const state = workspaceReducer(workspace(), { type: "sessionsError", botId: bot.id, message: "Offline" })
    const html = list(state, "recent")
    expect(html).toContain("Offline")
    expect(html).toContain("Retry")
    expect(html).toContain(older.title)
    expect(html).not.toContain("No matches")
    const placeholder = chat({ ...state, selectedBotId: bot.id })
    expect(placeholder).toContain("Offline")
    expect(placeholder).toContain("Retry")
    expect(placeholder).toContain("Open latest conversation")
    const disconnected = workspaceReducer(workspaceInitial(390), { type: "credential", state: { region: "global", state: "missing" } })
    expect(list(disconnected)).toContain("Choose account")
    expect(list(disconnected)).toContain("Import an A2A agent")
    expect(home(disconnected)).toContain("Connect Qoder")
    expect(home(disconnected)).not.toContain("New bot")
  })
})

describe("cached decisions", () => {
  test("the cached tool is readable but neither approval action is active until the history is current", () => {
    const sessionId = older.id
    const state = workspaceReducer({ ...workspace(), selectedBotId: bot.id, selectedSessionId: sessionId }, {
      type: "history", sessionId, session: older, events: [
        { id: "call", sessionId, type: "agent.tool_use", at: 10, tool: {
          toolUseId: "call", name: "Search", input: {}, status: "waiting", kind: "builtin",
        } },
        { id: "wait", sessionId, type: "session.status_idle", at: 20, stopReason: "requires_action" },
      ],
    })
    const loading = workspaceReducer(state, { type: "refresh", sessionId })
    const stale = workspaceReducer(loading, { type: "historyError", sessionId, message: "Offline" })
    for (const label of ["Allow", "Deny"]) {
      const disabled = new RegExp(`<button[^>]+disabled[^>]*>${label}</button>`)
      expect(chat(state)).toContain(`>${label}</button>`)
      expect(chat(state)).not.toMatch(disabled)
      expect(chat(loading)).toMatch(disabled)
      expect(chat(stale)).toMatch(disabled)
    }
  })

  test("only the answer card shows its draft, and neither reload nor offline mode allows submission", () => {
    const session = { ...older, botId: peer.id }
    const sessionId = session.id
    let state = workspaceReducer(workspaceInitial(390), { type: "a2aBots", bots: [peer] })
    state = workspaceReducer(state, { type: "sessions", botId: peer.id, rows: [session] })
    state = workspaceReducer(state, { type: "openConversation", botId: peer.id, sessionId })
    state = workspaceReducer(state, { type: "a2aRunStarted", sessionId, runId: "task", revision: 1 })
    state = workspaceReducer(state, { type: "a2aReconcile", sessionId, session, events: [], question: "Which?" })
    state = workspaceReducer(state, { type: "a2aAnswerDraft", sessionId, runId: "task", question: "Which?", text: "private-answer" })
    expect(hasUnsentWork(state)).toBe(true)
    expect(chats(state)[0]?.draft).toBe(true)
    expect(list(state, "waiting")).not.toContain("private-answer")
    expect(home(state)).not.toContain("private-answer")
    const loading = workspaceReducer(state, { type: "refresh", sessionId })
    const stale = workspaceReducer(loading, { type: "historyError", sessionId, message: "Offline" })
    const disabled = /<button[^>]+disabled[^>]*>Send answer<\/button>/
    expect(chat(state)).not.toMatch(disabled)
    for (const cached of [loading, stale]) {
      expect(chat(cached)).toContain('value="private-answer"')
      expect(chat(cached)).toMatch(disabled)
    }
    expect(hasUnsentWork(workspaceReducer(state, { type: "a2aEvents", sessionId, events: [], question: null }))).toBe(false)
  })
})

describe("draft privacy and navigation guard", () => {
  const entry: ConversationEntry = { load: "ready", stale: false, reload: 0 }
  const attachment = { id: "file_draft", name: "private-diagram.png", size: 42 }
  test("directories indicate unsent text and files without rendering or indexing them", () => {
    const history = workspaceReducer(workspace(), { type: "history", sessionId: latest.id, session: latest, events: [
      { id: "evt_a", sessionId: latest.id, type: "user.message", text: "private-history", at: 8000 },
      { id: "evt_b", sessionId: latest.id, type: "agent.message", text: latest.preview, at: 9000 },
    ] })
    const state = workspaceReducer({
      ...history, drafts: { [older.id]: "private-draft" }, parkedDrafts: { cn: { [latest.id]: "private-parked" } },
    }, { type: "pickAttachmentFinished", sessionId: latest.id, attachment })
    const rows = chats(state)
    expect(rows.map(row => row.draft)).toEqual([true, true])
    expect(matchingChats(rows, "private")).toHaveLength(0)
    for (const html of [list(state), list(state, "recent"), home(state)]) {
      expect(html).toContain("Draft")
      expect(html).not.toContain("private-")
    }
  })

  test("switching workspace guards all unsent work including parked drafts and an active file picker", () => {
    const state = workspace()
    expect(hasUnsentWork(state)).toBe(false)
    expect(hasUnsentWork({ ...state, drafts: { [latest.id]: " \n " } })).toBe(false)
    expect(hasUnsentWork({ ...state, drafts: { [latest.id]: "not sent" } })).toBe(true)
    const parked = { ...state, parkedDrafts: { cn: { [latest.id]: "pending" } } }
    expect(hasUnsentWork(parked)).toBe(true)
    expect(chats(parked).some(row => row.draft)).toBe(false)
    for (const pending of [{ sending: "sub_pending" }, { attachments: [attachment] }, { pickingAttachment: true }]) {
      expect(hasUnsentWork({ ...state, conversations: { [latest.id]: { ...entry, ...pending } } })).toBe(true)
    }
    expect(hasUnsentWork({ ...state, conversations: { [latest.id]: { ...entry, attachments: [], pickingAttachment: false } } })).toBe(false)
  })
})

describe("direct A2A workspace", () => {
  const connected = workspaceReducer(workspace(), { type: "a2aBots", bots: [peer] })
  const withActions = (state: WorkspaceState) => ({ ...api(state), a2aRetry: noop, a2aImport: noop })
  const sheet = (state: WorkspaceState, scan: boolean) => renderToStaticMarkup(
    <A2aImportDialog api={withActions(state)} scan={scan} paste onClose={noop} />,
  )
  test("the A2A filter and home open peers before their first chat and keep hosts out of previews", () => {
    const directory = list(connected, "a2a")
    expect(directory).toContain("Shared agents")
    expect(directory).toContain("Peer")
    expect(directory).not.toContain("Atlas")
    expect(directory).not.toContain(peer.host)
    expect(home(connected)).toContain("Connection saved")
    expect(home(connected)).not.toContain(peer.host)
    expect(list({ ...connected, search: "Atlas" }, "a2a")).toContain("No matches")
    expect(list({ ...connected, search: "Atlas" }, "a2a")).not.toContain(older.title)
    expect(list({ ...connected, search: peer.host }, "a2a")).toContain("Peer")
  })
  test("a matching peer remains in context after a failed update, and a new import starts clean", () => {
    let state = workspaceReducer(connected, { type: "a2aImport", botId: peer.id, open: true })
    expect(sheet(state, false)).not.toContain("Scan QR")
    expect(sheet(state, false)).toContain("Paste connection")
    state = workspaceReducer(state, { type: "a2aImportStarted" })
    expect(sheet(state, true)).toContain('aria-busy="true"')
    state = workspaceReducer(state, { type: "a2aImportError", message: "Camera unavailable" })
    const retry = sheet(state, true)
    expect(retry).toContain("Camera unavailable")
    expect(retry).toContain("Peer")
    expect(retry).toContain("Scan QR")
    expect(retry).toContain("Paste connection")
    expect(retry).not.toContain(peer.host)
    state = workspaceReducer(state, { type: "a2aImport", open: false })
    state = workspaceReducer(state, { type: "a2aImport", open: true })
    expect(sheet(state, false)).not.toContain("Peer")
    expect(sheet(state, false)).not.toContain("Camera unavailable")
  })
  test("details expose a display host only when expanded, and connection recovery is available even before a chat", () => {
    const html = renderToStaticMarkup(<A2aInspector api={withActions(connected)} bot={peer}
      layout="phone" onNewConversation={noop} onClose={noop} />)
    expect(html).toContain("Update connection")
    expect(html).toContain("<details>")
    expect(html.split("<details>")[0]).not.toContain(peer.host)
    expect(html).toContain(peer.host)
    expect(html).not.toContain(peer.agentUrl)
    const offline = { ...peer, state: "unreachable" as const, problem: "The agent did not answer." }
    const view = renderToStaticMarkup(<ConversationView api={withActions(connected)} bot={a2aBotView(offline)}
      a2a={offline} layout="phone" onBack={noop} onToggleInspector={noop} />)
    expect(view).toContain(offline.problem)
    expect(view).toContain("Retry")
    expect(view).toContain("Re-import")
  })
})
