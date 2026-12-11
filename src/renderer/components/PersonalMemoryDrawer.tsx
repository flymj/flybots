import { useState } from "react"
import { canConfirmMemory, memoryKindLabel, memoryTierLabel, type PersonalMemoryItemView, type PersonalMemoryScopeChoice } from "../../shared/personal-memory.ts"
import type { PersonalMemoryApi } from "../hooks/use-personal-memory.ts"

interface MemoryRowProps {
  item: PersonalMemoryItemView
  busy: boolean
  onEdit(candidateId: string, content: string, expectedRevision: number): Promise<boolean>
  onConfirm(candidateId: string, expectedRevision: number): Promise<boolean>
  onForget(candidateId: string, expectedRevision: number): Promise<boolean>
}

function MemoryRow({ item, busy, onEdit, onConfirm, onForget }: MemoryRowProps) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(item.content)
  const [confirmingForget, setConfirmingForget] = useState(false)

  const saveEdit = async () => {
    const trimmed = draft.trim()
    if (trimmed === "") return
    if (await onEdit(item.candidateId, trimmed, item.revision)) setEditing(false)
  }

  return (
    <li className="memory-item">
      <div className="memory-item-meta">
        <span className={`chip${item.tier === "confirmed" ? " memory-chip-confirmed" : ""}`}>{memoryTierLabel(item)}</span>
        <span className="chip">{memoryKindLabel(item.kind)}</span>
        {item.use === "profile" && <span className="chip">常驻</span>}
        <span className="muted memory-code">#{item.shortCode}</span>
      </div>
      {editing ? (
        <div className="memory-edit">
          <textarea
            aria-label="编辑记忆内容"
            rows={3}
            value={draft}
            disabled={busy}
            onChange={(event) => setDraft(event.target.value)}
          />
          <div className="memory-item-actions">
            <button type="button" disabled={busy || draft.trim() === ""} onClick={() => { void saveEdit() }}>
              {busy ? "保存中…" : "保存"}
            </button>
            <button type="button" className="quiet" disabled={busy} onClick={() => { setEditing(false); setDraft(item.content) }}>
              取消
            </button>
          </div>
        </div>
      ) : (
        <>
          <p className="memory-item-text">{item.content}</p>
          <div className="memory-item-actions">
            {canConfirmMemory(item) && (
              <button type="button" className="quiet" disabled={busy} title="确认为常驻记忆，每轮生效且不再过期" onClick={() => { void onConfirm(item.candidateId, item.revision) }}>
                确认
              </button>
            )}
            {item.kind !== "outcome" && (
              <button type="button" className="quiet" disabled={busy} onClick={() => { setDraft(item.content); setConfirmingForget(false); setEditing(true) }}>
                编辑
              </button>
            )}
            {confirmingForget ? (
              <>
                <button type="button" className="danger" disabled={busy} onClick={() => { setConfirmingForget(false); void onForget(item.candidateId, item.revision) }}>
                  确认遗忘
                </button>
                <button type="button" className="quiet" disabled={busy} onClick={() => setConfirmingForget(false)}>
                  取消
                </button>
              </>
            ) : (
              <button type="button" className="quiet" disabled={busy} onClick={() => setConfirmingForget(true)}>
                遗忘
              </button>
            )}
          </div>
        </>
      )}
    </li>
  )
}

export function PersonalMemoryDrawer({ api, agentName, onClose }: { api: PersonalMemoryApi; agentName: string; onClose(): void }) {
  const [newText, setNewText] = useState("")
  const [scope, setScope] = useState<PersonalMemoryScopeChoice>("agent")

  const submitAdd = async (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = newText.trim()
    if (trimmed === "") return
    if (await api.remember(trimmed, scope)) setNewText("")
  }

  const data = api.data

  return (
    <section className="header-capabilities memory-drawer card" aria-label="长期记忆">
      <div className="memory-drawer-head">
        <strong>长期记忆</strong>
        <div className="memory-drawer-head-actions">
          <button type="button" className="quiet" disabled={api.loading} onClick={() => { void api.refresh() }}>
            {api.loading ? "刷新中…" : "刷新"}
          </button>
          <button type="button" className="quiet" onClick={onClose}>关闭</button>
        </div>
      </div>

      <div className="memory-drawer-body">
        <form className="memory-add" onSubmit={(event) => { void submitAdd(event) }}>
          <textarea
            aria-label="新增一条记忆"
            rows={2}
            placeholder={scope === "person" ? "添加关于你本人的跨 Agent 信息（称呼、语言、回复风格等）…" : `为 ${agentName} 添加一条长期记忆…`}
            value={newText}
            disabled={api.adding}
            onChange={(event) => setNewText(event.target.value)}
          />
          <div className="memory-add-controls">
            <div className="memory-scope-toggle" role="group" aria-label="记忆作用范围">
              <button type="button" aria-pressed={scope === "agent"} onClick={() => setScope("agent")}>仅本 Agent</button>
              <button type="button" aria-pressed={scope === "person"} onClick={() => setScope("person")}>关于我（跨 Agent）</button>
            </div>
            <button type="submit" disabled={api.adding || newText.trim() === ""}>
              {api.adding ? "保存中…" : "记住"}
            </button>
          </div>
          {api.addError !== null && <p className="note warn" role="alert">{api.addError}</p>}
        </form>

        {api.error !== null && <p className="note warn" role="alert">{api.error}</p>}

        {api.loading && data === null ? (
          <p className="muted">正在读取记忆…</p>
        ) : data !== null && !data.supported ? (
          <p className="muted">当前引擎暂不支持查看个人记忆。</p>
        ) : data !== null && (
          <div className="memory-sections">
            <div className="memory-section">
              <div className="memory-section-head">
                <strong>本 Agent 的记忆</strong>
                <span className="muted">{data.agent.length} 条</span>
              </div>
              {data.agent.length === 0 ? (
                <p className="muted memory-empty">暂无专属记忆。</p>
              ) : (
                <ul className="memory-list">
                  {data.agent.map((item) => (
                    <MemoryRow
                      key={item.candidateId}
                      item={item}
                      busy={api.busyId === item.candidateId}
                      onEdit={api.edit}
                      onConfirm={(id, rev) => api.confirm(id, rev, "profile")}
                      onForget={api.forget}
                    />
                  ))}
                </ul>
              )}
            </div>

            <div className="memory-section">
              <div className="memory-section-head">
                <strong>关于我（跨 Agent）</strong>
                <span className="muted">{data.person.length} 条 · 对所有 Agent 生效</span>
              </div>
              {data.person.length === 0 ? (
                <p className="muted memory-empty">暂无跨 Agent 个人资料。</p>
              ) : (
                <ul className="memory-list">
                  {data.person.map((item) => (
                    <MemoryRow
                      key={item.candidateId}
                      item={item}
                      busy={api.busyId === item.candidateId}
                      onEdit={api.edit}
                      onConfirm={(id, rev) => api.confirm(id, rev, "profile")}
                      onForget={api.forget}
                    />
                  ))}
                </ul>
              )}
            </div>

            {data.outcomes.length > 0 && (
              <details className="memory-outcomes">
                <summary className="muted">近期工具异常记录（{data.outcomes.length}）</summary>
                <ul className="memory-list">
                  {data.outcomes.map((item) => (
                    <MemoryRow
                      key={item.candidateId}
                      item={item}
                      busy={api.busyId === item.candidateId}
                      onEdit={api.edit}
                      onConfirm={(id, rev) => api.confirm(id, rev, "retrieval")}
                      onForget={api.forget}
                    />
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </div>
    </section>
  )
}
