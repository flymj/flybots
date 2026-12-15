import { useMemo, useState } from "react"
import { canConfirmMemory, memoryKindLabel, memoryTierLabel, type PersonalMemoryItemView, type PersonalMemoryScopeChoice, type PersonalMemoryUse } from "../../shared/personal-memory.ts"
import type { PersonalMemoryApi } from "../hooks/use-personal-memory.ts"

interface MemoryRowProps {
  item: PersonalMemoryItemView
  busy: boolean
  selecting: boolean
  selected: boolean
  onToggleSelect(candidateId: string): void
  onEdit(candidateId: string, content: string, expectedRevision: number): Promise<boolean>
  onConfirm(candidateId: string, expectedRevision: number, use?: PersonalMemoryUse): Promise<boolean>
  onForget(candidateId: string, expectedRevision: number): Promise<boolean>
}

function matchesFilter(item: PersonalMemoryItemView, query: string): boolean {
  if (query === "") return true
  const needle = query.toLowerCase()
  return item.content.toLowerCase().includes(needle)
    || item.title.toLowerCase().includes(needle)
    || item.shortCode.toLowerCase().includes(needle)
    || memoryKindLabel(item.kind).toLowerCase().includes(needle)
    || memoryTierLabel(item).toLowerCase().includes(needle)
    || (item.origin === "a2a_dream" && ("a2a 沉淀".includes(needle) || "a2a_dream".includes(needle)))
}

function MemoryRow({ item, busy, selecting, selected, onToggleSelect, onEdit, onConfirm, onForget }: MemoryRowProps) {
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(item.content)
  const [confirmingForget, setConfirmingForget] = useState(false)

  const saveEdit = async () => {
    const trimmed = draft.trim()
    if (trimmed === "") return
    if (await onEdit(item.candidateId, trimmed, item.revision)) setEditing(false)
  }

  return (
    <li className={`memory-item${selected ? " is-selected" : ""}`}>
      <div className="memory-item-meta">
        {selecting && (
          <input
            type="checkbox"
            className="memory-select-box"
            aria-label={`选择记忆 #${item.shortCode}`}
            checked={selected}
            disabled={busy}
            onChange={() => onToggleSelect(item.candidateId)}
          />
        )}
        <span className={`chip${item.tier === "confirmed" ? " memory-chip-confirmed" : item.status === "pending" ? " memory-chip-pending" : ""}`}>{memoryTierLabel(item)}</span>
        <span className="chip">{memoryKindLabel(item.kind)}</span>
        {item.origin === "a2a_dream" && <span className="chip">A2A 沉淀</span>}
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
              item.status === "pending" ? (
                <>
                  <button type="button" className="quiet" disabled={busy} title="确认为常驻记忆，每轮生效且不再过期" onClick={() => { void onConfirm(item.candidateId, item.revision, "profile") }}>
                    常驻确认
                  </button>
                  <button type="button" className="quiet" disabled={busy} title="启用为按需检索记忆，仅在相关话题时注入" onClick={() => { void onConfirm(item.candidateId, item.revision, "retrieval") }}>
                    按需启用
                  </button>
                </>
              ) : (
                <button type="button" className="quiet" disabled={busy} title="确认为常驻记忆，每轮生效且不再过期" onClick={() => { void onConfirm(item.candidateId, item.revision, "profile") }}>
                  确认
                </button>
              )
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
  const [query, setQuery] = useState("")
  const [selecting, setSelecting] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [confirmingBatch, setConfirmingBatch] = useState(false)

  const submitAdd = async (event: React.FormEvent) => {
    event.preventDefault()
    const trimmed = newText.trim()
    if (trimmed === "") return
    if (await api.remember(trimmed, scope)) setNewText("")
  }

  const data = api.data
  const pendingAll = data?.pending ?? []
  const agentAll = data?.agent ?? []
  const personAll = data?.person ?? []
  const outcomesAll = data?.outcomes ?? []
  const totalCount = agentAll.length + personAll.length + pendingAll.length + outcomesAll.length
  const trimmedQuery = query.trim()

  const filtered = useMemo(() => ({
    pending: pendingAll.filter((item) => matchesFilter(item, trimmedQuery)),
    agent: agentAll.filter((item) => matchesFilter(item, trimmedQuery)),
    person: personAll.filter((item) => matchesFilter(item, trimmedQuery)),
    outcomes: outcomesAll.filter((item) => matchesFilter(item, trimmedQuery)),
  }), [pendingAll, agentAll, personAll, outcomesAll, trimmedQuery])

  const allItemsById = useMemo(() => {
    const map = new Map<string, PersonalMemoryItemView>()
    for (const item of [...pendingAll, ...agentAll, ...personAll, ...outcomesAll]) map.set(item.candidateId, item)
    return map
  }, [pendingAll, agentAll, personAll, outcomesAll])

  const selectedSet = useMemo(() => new Set(selectedIds.filter((id) => allItemsById.has(id))), [selectedIds, allItemsById])
  const visibleSelectable = useMemo(
    () => [...filtered.pending, ...filtered.agent, ...filtered.person, ...filtered.outcomes],
    [filtered],
  )
  const toggleSelect = (candidateId: string) => {
    setConfirmingBatch(false)
    setSelectedIds((prev) => (prev.includes(candidateId) ? prev.filter((id) => id !== candidateId) : [...prev, candidateId]))
  }
  const runBatchForget = async () => {
    if (api.forgetMany === undefined || selectedSet.size === 0) return
    const batch = [...selectedSet]
      .map((id) => allItemsById.get(id))
      .filter((item): item is PersonalMemoryItemView => item !== undefined)
      .map((item) => ({ candidateId: item.candidateId, expectedRevision: item.revision }))
    setConfirmingBatch(false)
    await api.forgetMany(batch)
    setSelectedIds([])
    setSelecting(false)
  }

  const batchBusy = api.batchBusy === true

  return (
    <section className="header-capabilities memory-drawer card" aria-label="长期记忆">
      <div className="memory-drawer-head">
        <strong>长期记忆</strong>
        <div className="memory-drawer-head-actions">
          {data?.supported === true && api.dreamNow !== undefined && (
            <button
              type="button"
              className="quiet"
              disabled={api.dreaming === true || api.loading || batchBusy}
              title="立即整理本 Agent 的记忆（合并重复条目、清理低价值记录）"
              onClick={() => { void api.dreamNow?.() }}
            >
              {api.dreaming === true ? "整理中…" : "立即整理"}
            </button>
          )}
          <button type="button" className="quiet" disabled={api.loading || batchBusy} onClick={() => { void api.refresh() }}>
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
            disabled={api.adding || batchBusy}
            onChange={(event) => setNewText(event.target.value)}
          />
          <div className="memory-add-controls">
            <div className="memory-scope-toggle" role="group" aria-label="记忆作用范围">
              <button type="button" aria-pressed={scope === "agent"} onClick={() => setScope("agent")}>仅本 Agent</button>
              <button type="button" aria-pressed={scope === "person"} onClick={() => setScope("person")}>关于我（跨 Agent）</button>
            </div>
            <button type="submit" disabled={api.adding || batchBusy || newText.trim() === ""}>
              {api.adding ? "保存中…" : "记住"}
            </button>
          </div>
          {api.addError !== null && <p className="note warn" role="alert">{api.addError}</p>}
        </form>

        {api.dreamNotice != null && <p className="note" role="status">{api.dreamNotice}</p>}
        {api.error !== null && <p className="note warn" role="alert">{api.error}</p>}

        {data?.supported === true && totalCount > 0 && (
          <div className="memory-toolbar">
            <input
              type="search"
              className="memory-search"
              aria-label="筛选记忆"
              placeholder="搜索记忆内容、分类或 #短码…"
              value={query}
              disabled={batchBusy}
              onChange={(event) => setQuery(event.target.value)}
            />
            {api.forgetMany !== undefined && (
              <button
                type="button"
                className="quiet"
                disabled={batchBusy}
                onClick={() => {
                  setSelecting((prev) => !prev)
                  setSelectedIds([])
                  setConfirmingBatch(false)
                }}
              >
                {selecting ? "取消批量" : "批量管理"}
              </button>
            )}
          </div>
        )}

        {selecting && (
          <div className="memory-batch-bar">
            <span className="muted">已选 {selectedSet.size} 条</span>
            <div className="memory-item-actions">
              <button
                type="button"
                className="quiet"
                disabled={batchBusy || visibleSelectable.length === 0}
                onClick={() => {
                  const allVisibleIds = visibleSelectable.map((item) => item.candidateId)
                  const allSelected = allVisibleIds.every((id) => selectedSet.has(id))
                  setSelectedIds(allSelected ? [] : allVisibleIds)
                  setConfirmingBatch(false)
                }}
              >
                {visibleSelectable.length > 0 && visibleSelectable.every((item) => selectedSet.has(item.candidateId)) ? "取消全选" : `全选当前 (${visibleSelectable.length})`}
              </button>
              {confirmingBatch ? (
                <>
                  <button type="button" className="danger" disabled={batchBusy || selectedSet.size === 0} onClick={() => { void runBatchForget() }}>
                    {batchBusy ? "遗忘中…" : `确认遗忘 ${selectedSet.size} 条`}
                  </button>
                  <button type="button" className="quiet" disabled={batchBusy} onClick={() => setConfirmingBatch(false)}>取消</button>
                </>
              ) : (
                <button type="button" className="danger" disabled={batchBusy || selectedSet.size === 0} onClick={() => setConfirmingBatch(true)}>
                  批量遗忘 ({selectedSet.size})
                </button>
              )}
            </div>
          </div>
        )}

        {api.loading && data === null ? (
          <p className="muted">正在读取记忆…</p>
        ) : data !== null && !data.supported ? (
          <p className="muted">当前引擎暂不支持查看个人记忆。</p>
        ) : data !== null && (
          <div className="memory-sections">
            {filtered.pending.length > 0 && (
              <div className="memory-section">
                <div className="memory-section-head">
                  <strong>待确认记忆</strong>
                  <span className="muted">{filtered.pending.length} 条 · 确认后才会生效</span>
                </div>
                <ul className="memory-list">
                  {filtered.pending.map((item) => (
                    <MemoryRow
                      key={item.candidateId}
                      item={item}
                      busy={batchBusy || api.busyId === item.candidateId}
                      selecting={selecting}
                      selected={selectedSet.has(item.candidateId)}
                      onToggleSelect={toggleSelect}
                      onEdit={api.edit}
                      onConfirm={(id, rev, use = "profile") => api.confirm(id, rev, use)}
                      onForget={api.forget}
                    />
                  ))}
                </ul>
              </div>
            )}

            <div className="memory-section">
              <div className="memory-section-head">
                <strong>本 Agent 的记忆</strong>
                <span className="muted">{trimmedQuery === "" ? `${agentAll.length} 条` : `${filtered.agent.length}/${agentAll.length} 条`}</span>
              </div>
              {filtered.agent.length === 0 ? (
                <p className="muted memory-empty">{trimmedQuery === "" ? "暂无专属记忆。" : "没有匹配的本 Agent 记忆。"}</p>
              ) : (
                <ul className="memory-list">
                  {filtered.agent.map((item) => (
                    <MemoryRow
                      key={item.candidateId}
                      item={item}
                      busy={batchBusy || api.busyId === item.candidateId}
                      selecting={selecting}
                      selected={selectedSet.has(item.candidateId)}
                      onToggleSelect={toggleSelect}
                      onEdit={api.edit}
                      onConfirm={(id, rev, use = "profile") => api.confirm(id, rev, use)}
                      onForget={api.forget}
                    />
                  ))}
                </ul>
              )}
            </div>

            <div className="memory-section">
              <div className="memory-section-head">
                <strong>关于我（跨 Agent）</strong>
                <span className="muted">{trimmedQuery === "" ? `${personAll.length} 条 · 对所有 Agent 生效` : `${filtered.person.length}/${personAll.length} 条`}</span>
              </div>
              {filtered.person.length === 0 ? (
                <p className="muted memory-empty">{trimmedQuery === "" ? "暂无跨 Agent 个人资料。" : "没有匹配的跨 Agent 资料。"}</p>
              ) : (
                <ul className="memory-list">
                  {filtered.person.map((item) => (
                    <MemoryRow
                      key={item.candidateId}
                      item={item}
                      busy={batchBusy || api.busyId === item.candidateId}
                      selecting={selecting}
                      selected={selectedSet.has(item.candidateId)}
                      onToggleSelect={toggleSelect}
                      onEdit={api.edit}
                      onConfirm={(id, rev, use = "profile") => api.confirm(id, rev, use)}
                      onForget={api.forget}
                    />
                  ))}
                </ul>
              )}
            </div>

            {filtered.outcomes.length > 0 && (
              <details className="memory-outcomes">
                <summary className="muted">近期工具异常记录（{filtered.outcomes.length}）</summary>
                <ul className="memory-list">
                  {filtered.outcomes.map((item) => (
                    <MemoryRow
                      key={item.candidateId}
                      item={item}
                      busy={batchBusy || api.busyId === item.candidateId}
                      selecting={selecting}
                      selected={selectedSet.has(item.candidateId)}
                      onToggleSelect={toggleSelect}
                      onEdit={api.edit}
                      onConfirm={(id, rev, use = "retrieval") => api.confirm(id, rev, use)}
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
