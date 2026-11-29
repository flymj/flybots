import { expect, test } from "bun:test"
import { renderToStaticMarkup } from "react-dom/server"
import { ConversationView } from "../src/qca-ui/ConversationView.tsx"
import type { QcaBot, QcaSession } from "../src/qca-ui/model.ts"
import { workspaceInitial, type WorkspaceApi } from "../src/qca-ui/useQcaWorkspace.ts"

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
