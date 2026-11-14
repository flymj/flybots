// A small protocol-faithful A2A 1.0 agent for the end-to-end run (JSON-RPC over HTTP, proto-JSON names as in the SDK's
// a2a-wire.ts): the Agent Card at `<agentUrl>/.well-known/agent-card.json`, and SendMessage / GetTask / ListTasks /
// CancelTask on `<agentUrl>`. It does not stream (the card says so, so the SDK polls GetTask). A message that starts with
// "ask:" parks the task in INPUT_REQUIRED until a reply arrives; anything else completes with "Echo: <text>".
// Erasable TypeScript only: it runs under Node's type stripping.
import { createServer, type IncomingMessage, type Server } from "node:http"
import type { AddressInfo } from "node:net"

interface Task { id: string; contextId: string; state: string; text: string; answer: string; question: string; created: number }

export interface FakeAgent { url: string; requests: Array<{ method: string; auth: string | null }>; close(): Promise<void> }

const read = (request: IncomingMessage): Promise<string> => new Promise((resolve) => { let body = ""; request.on("data", (chunk) => { body += String(chunk) }); request.on("end", () => resolve(body)) })

export async function startFakeA2a(options: { key?: string } = {}): Promise<FakeAgent> {
  const tasks = new Map<string, Task>()
  const requests: FakeAgent["requests"] = []
  let counter = 0
  let base = ""
  const view = (task: Task): Record<string, unknown> => {
    const done = task.state === "TASK_STATE_COMPLETED"
    return {
      id: task.id, contextId: task.contextId,
      status: { state: task.state, timestamp: new Date(task.created).toISOString(), ...(task.state === "TASK_STATE_INPUT_REQUIRED" ? { message: { messageId: `q-${task.id}`, role: "ROLE_AGENT", parts: [{ text: task.question }] } } : {}) },
      ...(done ? { artifacts: [{ artifactId: `a-${task.id}`, parts: [{ text: task.answer }] }] } : {}),
      history: [{ messageId: `u-${task.id}`, role: "ROLE_USER", parts: [{ text: task.text }] }],
    }
  }
  const settle = (task: Task): void => { setTimeout(() => { if (task.state === "TASK_STATE_WORKING") { task.state = "TASK_STATE_COMPLETED"; task.answer = `Echo: ${task.text}` } }, 250) }

  const server: Server = createServer(async (request, response) => {
    const auth = request.headers.authorization ?? null
    const send = (status: number, body: unknown): void => { response.writeHead(status, { "content-type": "application/json" }); response.end(JSON.stringify(body)) }
    const path = new URL(request.url ?? "/", base).pathname
    if (request.method === "GET" && path === "/a2a/agents/fake/.well-known/agent-card.json") {
      requests.push({ method: "card", auth })
      send(200, { name: "Fake Agent", description: "A fake A2A agent for the end-to-end run", version: "1", capabilities: { streaming: false }, supportedInterfaces: [{ protocolBinding: "JSONRPC", url: `${base}/a2a/agents/fake`, protocolVersion: "1.0" }] })
      return
    }
    if (request.method !== "POST" || path !== "/a2a/agents/fake") { send(404, {}); return }
    const rpc = JSON.parse(await read(request)) as { id: unknown; method: string; params: Record<string, any> }
    requests.push({ method: rpc.method, auth })
    if (options.key !== undefined && auth !== `Bearer ${options.key}`) { send(401, { error: "unauthorized" }); return }
    const reply = (result: unknown): void => send(200, { jsonrpc: "2.0", id: rpc.id, result })
    const fail = (code: number, message: string): void => send(200, { jsonrpc: "2.0", id: rpc.id, error: { code, message } })
    if (rpc.method === "SendMessage") {
      const message = rpc.params.message as { parts: Array<{ text?: string }>; taskId?: string; contextId?: string }
      const text = message.parts.map((part) => part.text ?? "").join("\n")
      if (message.taskId !== undefined) {
        const task = tasks.get(message.taskId)
        if (task === undefined) { fail(-32001, "task not found"); return }
        task.state = "TASK_STATE_COMPLETED"; task.answer = `Echo: ${text}`
        reply({ task: view(task) })
        return
      }
      counter += 1
      const asks = text.startsWith("ask:")
      const task: Task = { id: `task-${counter}`, contextId: message.contextId ?? `ctx-${counter}`, state: asks ? "TASK_STATE_INPUT_REQUIRED" : "TASK_STATE_WORKING", text, answer: "", question: "Which one?", created: Date.now() }
      tasks.set(task.id, task)
      if (!asks) settle(task)
      reply({ task: view(task) })
      return
    }
    if (rpc.method === "GetTask") { const task = tasks.get(String(rpc.params.id)); if (task === undefined) fail(-32001, "task not found"); else reply(view(task)); return }
    if (rpc.method === "CancelTask") { const task = tasks.get(String(rpc.params.id)); if (task === undefined) fail(-32001, "task not found"); else { task.state = "TASK_STATE_CANCELED"; reply(view(task)) } return }
    if (rpc.method === "ListTasks") {
      const size = Number(rpc.params.pageSize ?? 50)
      if (!(size >= 1 && size <= 100)) { fail(-32602, "pageSize must be between 1 and 100"); return }
      reply({ tasks: [...tasks.values()].filter((task) => task.contextId === rpc.params.contextId).map(view), nextPageToken: "", pageSize: size, totalSize: tasks.size })
      return
    }
    fail(-32601, "method not found")
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  return { url: `${base}/a2a/agents/fake`, requests, close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()) }) }
}
