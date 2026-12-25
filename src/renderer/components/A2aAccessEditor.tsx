import { useEffect, useState } from "react"
import { A2A_GRANT_LIMITS, type A2aGrantInputView, type A2aGrantView } from "../../shared/a2a-grants.ts"
import type { McpServerView, McpTestedToolView } from "../../shared/extensions.ts"
import type { AgentTarget } from "../../shared/ipc.ts"

/** The ticked tools of each server; a tool maps each limited argument to its values, one per line, as typed. */
export type A2aDraft = { full: boolean; servers: Record<string, Record<string, Record<string, string>>> }
type Tools = { state: "loading" } | { state: "failed"; message: string } | { state: "ok"; readOnly: boolean; tools: McpTestedToolView[] }

export function draftOf(grant: A2aGrantView | undefined): A2aDraft {
  return {
    full: grant?.full === true,
    servers: Object.fromEntries((grant?.servers ?? []).map((server) => [server.serverId, Object.fromEntries(server.tools.map((tool) =>
      [tool.name, Object.fromEntries(Object.entries(tool.only ?? {}).map(([name, values]) => [name, values.join("\n")]))]))])),
  }
}

export function grantOf(draft: A2aDraft): A2aGrantInputView {
  return {
    full: draft.full,
    servers: Object.entries(draft.servers).flatMap(([serverId, tools]) => {
      const list = Object.entries(tools).map(([name, args]) => {
        const only = Object.fromEntries(Object.entries(args).flatMap(([arg, raw]) => {
          const values = [...new Set(raw.split("\n").map((value) => value.trim()).filter(Boolean))]
          return values.length === 0 ? [] : [[arg, values]]
        }))
        return { name, ...(Object.keys(only).length === 0 ? {} : { only }) }
      })
      return list.length === 0 ? [] : [{ serverId, tools: list }]
    }),
  }
}

interface ViewProps {
  draft: A2aDraft
  servers: readonly McpServerView[]
  changed: ReadonlySet<string>
  tools: Record<string, Tools>
  agentRef: string
  busy: boolean
  notice: { tone: "ok" | "warn"; text: string } | null
  onChange(draft: A2aDraft): void
  onOpen(serverId: string): void
  onSave(): void
}

export function A2aAccessView({ draft, servers, changed, tools, agentRef, busy, notice, onChange, onOpen, onSave }: ViewProps) {
  const setTool = (serverId: string, name: string, args: Record<string, string> | null) => {
    const next = { ...draft.servers[serverId] }
    if (args === null) delete next[name]; else next[name] = args
    onChange({ ...draft, servers: { ...draft.servers, [serverId]: next } })
  }
  const known = new Set(servers.map((server) => server.serverId))
  const rows = [...servers.map((server) => ({ serverId: server.serverId, label: server.label, mounted: server.mountedAgents.includes(agentRef), gone: false })),
    ...Object.keys(draft.servers).filter((id) => !known.has(id)).map((serverId) => ({ serverId, label: serverId, mounted: false, gone: true }))]
  return (
    <div className="a2a-access">
      <p className="muted">默认就能对话、联网查询、查这个 Agent 的知识库，以及使用它的只读 MCP 工具。会改动内容的工具需要在这里勾选。</p>
      <fieldset disabled={busy}>
        <legend>勾选的工具会直接执行，不再问你</legend>
        {rows.length === 0 && <p className="muted">还没有 MCP 服务。先在“技能与工具”里添加，例如代码评审服务。</p>}
        {rows.map((row) => {
          const picked = draft.servers[row.serverId] ?? {}
          const count = Object.keys(picked).length
          const listed = tools[row.serverId]
          const offered = listed?.state === "ok" ? listed.tools : []
          const missing = listed?.state === "ok" || row.gone ? Object.keys(picked).filter((name) => !offered.some((tool) => tool.name === name)) : []
          return (
            <details key={row.serverId} open={listed !== undefined || (row.gone && count > 0)} onToggle={(event) => { if (event.currentTarget.open && listed === undefined && !row.gone) onOpen(row.serverId) }}>
              <summary>{row.label}{count > 0 && <span className="chip">已勾选 {count} 个</span>}</summary>
              {changed.has(row.serverId) && <p className="note warn">这个服务的地址或配置变过，之前的勾选已停用。核对后重新保存即可恢复。</p>}
              {row.gone && <p className="note warn">这个服务已经移除。取消勾选并保存可以清理。</p>}
              {listed?.state === "loading" && <p className="muted" role="status">正在读取工具…</p>}
              {listed?.state === "failed" && <p className="note warn" role="alert">{listed.message} <button type="button" onClick={() => onOpen(row.serverId)}>重试</button></p>}
              {listed?.state === "ok" && offered.length === 0 && <p className="muted">这个服务没有工具。</p>}
              {offered.map((tool) => {
                const args = picked[tool.name]
                const openToAll = tool.level === "read" && row.mounted
                const refused = tool.level !== "read" && listed?.state === "ok" && listed.readOnly
                if (openToAll && args === undefined) return <div className="a2a-access-tool" key={tool.name}><span>{tool.name}</span><small className="muted">只读，已默认开放</small></div>
                return (
                  <div className="a2a-access-tool" key={tool.name}>
                    <label title={tool.description}>
                      <input type="checkbox" checked={args !== undefined} disabled={refused && args === undefined} onChange={(event) => setTool(row.serverId, tool.name, event.target.checked ? {} : null)} />
                      <span>{tool.name}</span>
                    </label>
                    <small className="muted">{refused ? "这个服务设为只读，不能使用" : tool.level === "read" ? "只读" : tool.level === "high" ? "高风险" : "会改动内容"}</small>
                    {args !== undefined && (tool.textArguments ?? []).length > 0 && (
                      <details className="a2a-access-only" open={Object.values(args).some((value) => value.trim() !== "")}>
                        <summary>限定参数</summary>
                        <p className="muted">每行一个允许的值，例如项目名。留空表示不限。</p>
                        {tool.textArguments!.map((name) => (
                          <label key={name}><span>{name}</span>
                            <textarea rows={2} value={args[name] ?? ""} aria-label={`${tool.name} 的 ${name} 允许的值`} spellCheck={false} onChange={(event) => setTool(row.serverId, tool.name, { ...args, [name]: event.target.value })} />
                          </label>
                        ))}
                      </details>
                    )}
                  </div>
                )
              })}
              {missing.map((name) => (
                <div className="a2a-access-tool" key={name}>
                  <label><input type="checkbox" checked onChange={() => setTool(row.serverId, name, null)} /><span>{name}</span></label>
                  <small className="muted">已不可用</small>
                </div>
              ))}
            </details>
          )
        })}
      </fieldset>
      <label className={`a2a-access-full${draft.full ? " is-on" : ""}`}>
        <input type="checkbox" checked={draft.full} disabled={busy} onChange={(event) => onChange({ ...draft, full: event.target.checked })} />
        <span><strong>完整授权</strong><small>对方能让它做你自己私聊时能做的事，包括运行命令、读写电脑上的文件和使用你的账号。只给完全信任的人。</small></span>
      </label>
      <div className="choices">
        <button type="button" className="primary" disabled={busy} onClick={onSave}>{busy ? "正在保存…" : "保存权限"}</button>
        {notice && <span className={notice.tone === "warn" ? "note warn" : "muted"} role={notice.tone === "warn" ? "alert" : "status"}>{notice.text}</span>}
      </div>
    </div>
  )
}

/** What one outside caller (an A2A key's id, or `contact:<id>`) may do with one Agent. */
export function A2aAccessEditor({ botId, agent, caller }: { botId: string; agent: AgentTarget; caller: string }) {
  const [draft, setDraft] = useState<A2aDraft | null>(null)
  const [changed, setChanged] = useState<ReadonlySet<string>>(new Set())
  const [servers, setServers] = useState<McpServerView[]>([])
  const [tools, setTools] = useState<Record<string, Tools>>({})
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [notice, setNotice] = useState<ViewProps["notice"]>(null)

  const show = (grants: readonly A2aGrantView[]) => {
    const grant = grants.find((item) => item.caller === caller)
    setDraft(draftOf(grant))
    setChanged(new Set(grant?.servers.filter((server) => server.changed).map((server) => server.serverId)))
  }
  const load = async (current: () => boolean) => {
    setProblem(null)
    const [grants, listed] = await Promise.all([window.flybots.listA2aGrants(botId, agent), window.flybots.listMcpServers(botId)])
    if (!current()) return
    if (!grants.ok) { setProblem(grants.error.message); return }
    if (grants.value.status !== "ok") { setProblem(grants.value.reason); return }
    if (!listed.ok) { setProblem(listed.error.message); return }
    setServers(listed.value.status === "ok" ? listed.value.servers : [])
    show(grants.value.grants)
  }
  useEffect(() => {
    let live = true
    void load(() => live)
    return () => { live = false }
  }, [botId, agent.ownerAccountId, agent.agentId, caller])

  const open = async (serverId: string) => {
    setTools((current) => ({ ...current, [serverId]: { state: "loading" } }))
    const result = await window.flybots.testMcpServer(botId, serverId)
    setTools((current) => ({ ...current, [serverId]: result.ok ? { state: "ok", readOnly: result.value.readOnly, tools: result.value.tools } : { state: "failed", message: result.error.message } }))
  }
  const save = async () => {
    if (draft === null) return
    const grant = grantOf(draft)
    if (grant.servers.length > A2A_GRANT_LIMITS.servers || grant.servers.some((server) => server.tools.length > A2A_GRANT_LIMITS.toolsPerServer)) {
      setNotice({ tone: "warn", text: `最多 ${A2A_GRANT_LIMITS.servers} 个服务，每个服务最多 ${A2A_GRANT_LIMITS.toolsPerServer} 个工具。` })
      return
    }
    setBusy(true); setNotice(null)
    const result = await window.flybots.setA2aGrant(botId, agent, caller, grant)
    setBusy(false)
    if (!result.ok) { setNotice({ tone: "warn", text: result.error.message }); return }
    if (!result.value.saved) { setNotice({ tone: "warn", text: "你取消了确认，没有保存。" }); return }
    show(result.value.grants)
    setNotice({ tone: "ok", text: "已保存，立即生效。" })
  }

  if (problem !== null) return <p className="note warn" role="alert">{problem} <button type="button" onClick={() => void load(() => true)}>重试</button></p>
  if (draft === null) return <p className="muted" role="status">正在读取权限…</p>
  return <A2aAccessView draft={draft} servers={servers} changed={changed} tools={tools} agentRef={`${agent.ownerAccountId}/${agent.agentId}`} busy={busy} notice={notice}
    onChange={(next) => { setDraft(next); setNotice(null) }} onOpen={(id) => void open(id)} onSave={() => void save()} />
}
