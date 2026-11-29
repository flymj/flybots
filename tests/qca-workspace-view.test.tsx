import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ConversationView } from "../src/qca-ui/ConversationView.tsx"
import { NewBotDialog } from "../src/qca-ui/NewBotDialog.tsx"
import type { QcaBot, QcaSession } from "../src/qca-ui/model.ts"
import { workspaceInitial, workspaceReducer, type WorkspaceApi } from "../src/qca-ui/useQcaWorkspace.ts"

test("a phone with a listed conversation and no selection offers a way to open it", () => {
  const bot: QcaBot = {
    id: "qca-alpha", region: "global", templateId: "tpl_alpha", identityId: "idn_alpha",
    name: "Alpha", description: "", accent: "#1971c2",
  }
  const row: QcaSession = {
    id: "sess_fresh", botId: bot.id, title: "", status: "idle", updatedAt: 10_000, preview: "", outcome: "unknown",
  }
  const noop = () => {}
  const api: WorkspaceApi = {
    state: {
      ...workspaceInitial(500), selectedBotId: bot.id, phoneScreen: "chat",
      sessionsByBot: { [bot.id]: { load: "ready", rows: [row] } },
    },
    dispatch: noop, refreshCatalog: noop, reloadSessions: noop, send: noop, confirm: noop,
    cancel: noop, createSession: noop, createBot: noop, connect: noop, disconnect: noop, reloadCredentials: noop,
    registerNotifications: noop, unregisterNotifications: noop,
  }
  const markup = renderToStaticMarkup(<ConversationView api={api} bot={bot} layout="phone" onBack={noop} onToggleInspector={noop} />)
  expect(markup).toContain("Open latest conversation")
  expect(markup).not.toContain('aria-label="Message"')
})

test("a created conversation reports its explicit override and warns on a missing receipt", () => {
  const bot: QcaBot = {
    id: "qca-alpha", region: "global", templateId: "tmpl_alpha", identityId: "idn_alpha",
    name: "Alpha", description: "", accent: "#1971c2",
  }
  const session: QcaSession = {
    id: "sess_fresh", botId: bot.id, title: "", status: "idle", updatedAt: 10_000, preview: "", outcome: "unknown",
  }
  const noop = () => {}
  const initial = workspaceReducer({ ...workspaceInitial(500), selectedBotId: bot.id, phoneScreen: "chat" },
    { type: "createSessionStarted", botId: bot.id })
  const requested = { model: "model-a", effort: "high" }
  const state = workspaceReducer(initial, { type: "newConversation", session, modelOverride: requested })
  const api: WorkspaceApi = {
    state,
    dispatch: noop, refreshCatalog: noop, reloadSessions: noop, send: noop, confirm: noop,
    cancel: noop, createSession: noop, createBot: noop, connect: noop, disconnect: noop, reloadCredentials: noop,
    registerNotifications: noop, unregisterNotifications: noop,
  }
  const render = (state: WorkspaceApi["state"]) => renderToStaticMarkup(
    <ConversationView api={{ ...api, state }} bot={bot} layout="phone" onBack={noop} onToggleInspector={noop} />,
  )
  expect(state.selectedSessionId).toBe(session.id)
  expect(render(state)).toContain("Qoder created this conversation")
  expect(render(state)).not.toContain("Session model override")
  const refreshed = workspaceReducer(state, {
    type: "history", sessionId: session.id, session: { ...session, modelOverride: requested }, events: [],
  })
  const markup = render(refreshed)
  expect(markup).toContain("Session model override")
  expect(markup).toContain("Reasoning high")
  expect(markup).toContain("Refresh session model override")
  expect(markup).not.toContain("Qoder created this conversation")
})

test("an empty environment catalog offers desktop creation and mobile guidance", () => {
  const noop = () => {}
  const api: WorkspaceApi = {
    state: {
      ...workspaceInitial(500),
      catalog: { load: "ready", view: {
        region: "global", bots: [], identities: [{ id: "idn_alpha", name: "Account" }], environments: [], fetchedAt: 1,
      } },
    },
    dispatch: noop, refreshCatalog: noop, reloadSessions: noop, send: noop, confirm: noop,
    cancel: noop, createSession: noop, createBot: noop, connect: noop, disconnect: noop, reloadCredentials: noop,
    registerNotifications: noop, unregisterNotifications: noop,
  }
  const desktop = renderToStaticMarkup(<NewBotDialog api={{ ...api, createEnvironment: async () => undefined }} onClose={noop} />)
  expect(desktop).toContain("New cloud environment name")
  expect(desktop).toContain("Cursor Origin CLI")
  expect(desktop).toContain("Qoder manages cloud networking.")
  const mobile = renderToStaticMarkup(<NewBotDialog api={api} onClose={noop} />)
  expect(mobile).toContain("Create a cloud environment in Flybots on desktop, then refresh.")
  const listed = {
    ...api, state: { ...api.state, catalog: { load: "ready" as const, view: {
      ...api.state.catalog.view!, environments: [{ id: "env_a", name: "Cloud" }],
    } } },
  }
  const withModelCatalog = renderToStaticMarkup(<NewBotDialog api={listed} loadModels={async () => []} onClose={noop} />)
  expect(withModelCatalog).toContain('selected="">Auto</option>')
  expect(withModelCatalog).toContain("Sets the template’s starting model")
  expect(renderToStaticMarkup(<NewBotDialog api={listed} onClose={noop} />)).not.toContain("starting model")
})
