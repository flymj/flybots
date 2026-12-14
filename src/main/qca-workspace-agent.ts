import type { AgentBackend, QcaOutboundDelivery } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { QcaRegion } from "../qca-ui/model.ts"
import type { QcaShellService } from "./qca-shell.ts"

// Reserved routing identity on the desktop queue. No Forward call uses this card.
export function workspaceTarget(region: QcaRegion) {
  const host = region === "cn" ? "api.qoder.com.cn" : "api.qoder.com"
  return {
    id: `qca_workspace_${region}`, name: `QCA Workspace (${region})`,
    agentUrl: `https://${host}/api/v1/forward/templates/tmpl_flybots_workspace/a2a/agent-card.json?identity_id=idn_flybots_workspace`,
    description: 'QCA management. Send one JSON object per call: {"op":"catalog"}; create_environment(name,git?,cursorOrigin?); create_bot(name,purpose,environmentId,identityId); create_session(botId,title?); send(sessionId,text); status(sessionId); result(sessionId,after?); files(sessionId); download(sessionId,fileId); cancel(sessionId). Use op plus named fields. Only sessions you create. Poll status until complete, read result and files then download for a local artifact revision.',
  }
}

export async function workspaceCommand(shell: QcaShellService, backend: AgentBackend, delivery: QcaOutboundDelivery, allowed: () => boolean) {
  const { region } = delivery.target
  const caller = delivery.callerAgentId
  const submission = delivery.deliveryId
  const check = () => { if (!allowed()) throw Error("permission_denied") }
  if (!caller || delivery.operation !== "start" || !delivery.message) throw Error("permission_denied")
  let args: Record<string, unknown>
  try { args = JSON.parse(delivery.message) } catch { throw Error("invalid_request") }
  if (!args || typeof args !== "object" || Array.isArray(args)) throw Error("invalid_request")
  const field = (key: string, max = 200) => {
    const value = args[key]
    if (typeof value !== "string" || !value.trim() || value.length > max) throw Error("invalid_request")
    return value
  }
  const json = (data: unknown) => {
    check()
    const text = JSON.stringify(data)
    if (text.length > 60000) throw Error("result_too_large")
    return { text }
  }
  check()
  if ((await shell.credentialState({ region })).state !== "connected") throw Error("permission_denied")
  check()
  switch (args.op) {
    case "catalog": {
      const { bots, identities, environments } = await shell.catalog({ region })
      return json({ bots: bots.map(({id,name}) => ({id,name})), identities: identities.map(({id,name}) => ({id,name})), environments: environments.map(({id,name}) => ({id,name})) })
    }
    case "create_environment":
      return json(await shell.createEnvironment({ region, submission, name: field("name", 80), git: args.git === true, cursorOrigin: args.cursorOrigin === true }))
    case "create_bot":
      return json(await shell.createBot({ region, submission, name: field("name", 80), purpose: field("purpose", 2000), identityId: field("identityId"), environmentId: field("environmentId") }))
    case "create_session": {
      const botId = field("botId")
      if (!shell.workspaceBot(region, botId)) throw Error("permission_denied")
      return json(await shell.createSession({ botId, submission, ...(args.title === undefined ? {} : { title: field("title") }) }, caller))
    }
  }
  const sessionId = field("sessionId")
  if (!shell.workspaceSession(region, sessionId, caller)) throw Error("permission_denied")
  switch (args.op) {
    case "send": return json(await shell.send({ sessionId, submission, text: field("text", 32000) }))
    case "cancel": return json(await shell.cancel({ sessionId, submission }))
    case "status": {
      const session = await shell.session({ sessionId })
      return json({ ...session, hint: session.status === "idle" ? "Read result for the stop reason" : undefined })
    }
    case "result": {
      const page = await shell.history({ sessionId, ...(args.after === undefined ? {} : { after: field("after") }) })
      const events = page.events.filter(e => e.type === "agent.message" || e.type === "session.status_idle" || e.type === "session.error").map(({ id, type, text, stopReason }) => ({ id, type, text, stopReason }))
      return json({ events, after: page.lastEventId, hasMore: page.hasMore })
    }
    case "files": return json(await shell.workspaceFiles(region, sessionId))
    case "download": {
      if (!backend.uploadFile) throw Error("uploads_unavailable")
      const file = await shell.workspaceDownload(region, sessionId, field("fileId"))
      check()
      const uploaded = await backend.uploadFile(file)
      check()
      return { uploadId: uploaded.uploadId }
    }
    default: throw Error("invalid_request")
  }
}
