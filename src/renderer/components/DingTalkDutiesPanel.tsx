import { useCallback, useEffect, useRef, useState } from "react"
import type { DutyAction, DutyGroup, DutyResult, DutyTwin } from "../../shared/dingtalk-duties.ts"
import { dutyProfileLabel, resolveDutyProfile, scopeDutyTwins, DWS_CONNECTION_HELP } from "../state/dingtalk-duty-profiles.ts"
import type { DutySearch, DutySearchTerm } from "../state/dingtalk-duty-request.ts"
import { DingTalkDutyEditor, dutySummary, needsDutyAccess } from "./DingTalkDutyEditor.tsx"

export interface DutyPanelProps {
  botId: string
  agentId: string
  ownerAccountId: string
  onConnectDws?: (() => void) | undefined
  onRequestHandled?: ((nonce: number) => void) | undefined
  refreshKey?: number
  request?: (DutySearch & { nonce: number }) | undefined
}

class DutyAccessError extends Error {}
const accessFailure = new Set(["account_changed", "dws_profile_catalog_changed", "duty_profile_catalog_invalid", "duty_profiles_unsupported", "dws_identity_unavailable", "unauthorized", "forbidden", "scope_required", "not_granted", "management_required"])
const states: Readonly<Record<string, string>> = { stopped: "已停止", connecting: "连接中", ready: "账号订阅就绪", degraded: "连接异常", held: "等待恢复" }
type Listing = Extract<DutyResult, { kind: "list" }>
type Found = Extract<DutyResult, { kind: "search" }> & { twinId: string; query: string }

function DutySwitch({ enabled, label, disabled, onClick }: { enabled: boolean; label: string; disabled: boolean; onClick(): void }) {
  return <button type="button" className="routine-switch" aria-label={label} title={label} aria-pressed={enabled} disabled={disabled} onClick={onClick}>
    <span className="routine-switch-thumb" aria-hidden="true" />
  </button>
}

export function DingTalkDutiesPanel(props: DutyPanelProps) {
  return <DutyPanel key={JSON.stringify([props.botId, props.ownerAccountId, props.agentId])} {...props} />
}
function DutyPanel({ botId, ownerAccountId, agentId, refreshKey, request, onRequestHandled, onConnectDws }: DutyPanelProps) {
  const [listing, setListing] = useState<Listing | null>(null)
  const twins = listing?.twins ?? null
  const profiles = listing?.profiles
  const [profileChoice, setProfileChoice] = useState<string | null>(null)
  const [scopeWarning, setScopeWarning] = useState("")
  const [showHelp, setShowHelp] = useState(false)
  const profileScope = useRef<string | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [readError, setReadError] = useState("")
  const [notice, setNotice] = useState("")
  const [add, setAdd] = useState(false)
  const [twinChoice, setTwinChoice] = useState("")
  const [query, setQuery] = useState("")
  const [queryChoices, setQueryChoices] = useState<DutySearchTerm[]>([])
  const [lastSearch, setFound] = useState<Found | null>(null)
  const panelElement = useRef<HTMLElement>(null)
  const [searching, setSearching] = useState(false)
  const [editor, setEditor] = useState<{ twinId: string; group: DutyGroup } | null>(null)
  const authority = useRef(0)
  const reading = useRef(0), searchSeq = useRef(0), writing = useRef(false), alive = useRef(true)
  const selectedProfile = profiles?.find(p => p.id === profileChoice) ?? (profileChoice === null && profiles?.length === 1 ? profiles[0] : undefined)
  const availableTwins = scopeDutyTwins(twins ?? [], profiles, profileChoice)
  const selectedTwin = availableTwins.find(t => t.id === twinChoice) ?? (availableTwins.length === 1 ? availableTwins[0] : undefined)
  const canPickGroup = selectedProfile !== undefined || (profiles === undefined && profileChoice === null)
  const accountLabel = (twin: DutyTwin) => {
    const profile = profiles?.find(p => p.id === twin.profileId)
    return profile && profiles ? dutyProfileLabel(profile, profiles) : "当前钉钉账号（旧版引擎）"
  }
  const found = lastSearch && lastSearch.twinId === selectedTwin?.id && lastSearch.query === query.trim() ? lastSearch : null
  const editorTwin = twins?.find(t => t.id === editor?.twinId)
  const currentGroup = editorTwin?.groups.find(g => g.id === editor?.group.id)

  const call = useCallback(async (action: DutyAction) => {
    const epoch = authority.current
    const result = await window.flybots.dingTalkDuties({ botId, ownerAccountId, agentId, action })
    if (epoch !== authority.current) throw new DutyAccessError()
    if (!result.ok) {
      if (accessFailure.has(result.error.code)) {
        ++authority.current
        // Purge former-owner data and fence all outstanding replies. Only an explicit new list can restore it.
        if (alive.current) {
          ++reading.current; ++searchSeq.current
          setListing(null); setProfileChoice(null); setScopeWarning(""); setShowHelp(false); profileScope.current = undefined; setEditor(null); setFound(null); setSearching(false); setAdd(false)
          setTwinChoice(""); setQuery(""); setQueryChoices([]); setNotice(""); setError("")
          setLoading(false); setReadError(result.error.message)
        }
        throw new DutyAccessError(result.error.message)
      }
      throw Error(result.error.message)
    }
    return result.value
  }, [botId, ownerAccountId, agentId])
  const read = useCallback(async () => {
    const seq = ++reading.current
    setLoading(true)
    try {
      const result = await call({ kind: "list" })
      if (result.kind !== "list") throw Error("引擎未返回群列表，请刷新。")
      if (!alive.current || seq !== reading.current) return
      const nextScope = JSON.stringify(result.profiles?.map(p => ({ id: p.id, label: p.label, aliases: [...(p.aliases ?? [])].sort() })).sort((a, b) => a.id.localeCompare(b.id)) ?? null)
      if (profileScope.current !== undefined && profileScope.current !== nextScope) {
        // Re-auth and profile removal invalidate search handles, active editors, and all in-flight UI replies.
        ++authority.current; ++searchSeq.current
        setProfileChoice(""); setTwinChoice(""); setEditor(null); setFound(null); setQueryChoices([]); setQuery(""); setSearching(false); setError(""); setNotice("")
        setScopeWarning("此引擎的钉钉账号已变化，请重新核对并选择。")
      }
      profileScope.current = nextScope
      setListing(result); setReadError("")
      setEditor(previous => previous && !result.twins.some(t => t.id === previous.twinId && t.groups.some(g => g.id === previous.group.id)) ? null : previous)
    } catch (e) {
      if (alive.current && seq === reading.current) setReadError(e instanceof Error ? e.message : "未能读取群列表，请检查引擎连接后刷新。")
    } finally { if (alive.current && seq === reading.current) setLoading(false) }
  }, [call])
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false; ++reading.current; ++searchSeq.current }
  }, [])
  useEffect(() => { void read() }, [read, refreshKey])

  function clearSearch() { ++searchSeq.current; setSearching(false); setFound(null) }
  const search = useCallback(async (twinId: string, term: string) => {
    if (!term.trim()) return
    const seq = ++searchSeq.current
    setSearching(true); setFound(null); setError(""); setNotice("")
    try {
      const result = await call({ kind: "search", twinId, query: term.trim() })
      if (result.kind !== "search") throw Error("引擎未返回搜索结果，请重试。")
      if (alive.current && seq === searchSeq.current) setFound({ ...result, twinId, query: term.trim() })
    } catch (e) {
      if (alive.current && seq === searchSeq.current) {
        setError(e instanceof Error ? e.message : "搜索失败，请重试。")
        // A rotated profile/twin can refuse the old search. Re-read and invalidate its displayed data.
        if (!(e instanceof DutyAccessError)) await read()
      }
    } finally { if (alive.current && seq === searchSeq.current) setSearching(false) }
  }, [call, read])
  // DWS issues short-lived candidate handles. Clear the previous selection when the first handle expires.
  useEffect(() => {
    if (!lastSearch?.candidates.length) return
    const expiresAt = Math.min(...lastSearch.candidates.map(c => c.expiresAt))
    const timer = setTimeout(() => { clearSearch(); setQueryChoices([]); setError("群搜索结果已过期，请重新搜索。") }, Math.max(0, expiresAt - Date.now()))
    return () => clearTimeout(timer)
  }, [lastSearch])
  const chooseScopedTerm = useCallback((term: DutySearchTerm) => {
    clearSearch(); setQuery(term.query); setError(""); setNotice("")
    const scope = resolveDutyProfile(profiles, term.profileHint)
    setProfileChoice(scope.choice); setScopeWarning(scope.warning); setTwinChoice("")
    const matches = scopeDutyTwins(twins ?? [], profiles, scope.choice)
    if (term.query.trim() && matches.length === 1) void search(matches[0]!.id, term.query)
  }, [twins, profiles, search])
  const handled = useRef<number | null>(null)
  useEffect(() => {
    if (!request || handled.current === request.nonce || twins === null) return
    handled.current = request.nonce
    setQueryChoices(request.targets ?? (request.queries ?? []).map(query => ({query})))
    setEditor(null); setAdd(true); chooseScopedTerm(request)
    panelElement.current?.scrollIntoView?.({ block: "start" })
    onRequestHandled?.(request.nonce)
  }, [request, twins, chooseScopedTerm, onRequestHandled])

  async function change(action: DutyAction, message: string, done?: () => void) {
    if (writing.current) return
    let refresh = true
    writing.current = true; setBusy(true); setError(""); setNotice("")
    try {
      const result = await call(action)
      if (result.kind !== "changed") throw Error("引擎未确认修改。请刷新后核对群设置。")
      if (alive.current) { done?.(); setNotice(message) }
    } catch (e) {
      if (e instanceof DutyAccessError) refresh = false
      else if (alive.current) {
        if (action.kind === "bind") { clearSearch(); setQueryChoices([]) }
        setError(e instanceof Error ? e.message : "请求未完成，请刷新并核对已保存的设置。")
      }
    } finally {
      if (alive.current && refresh) await read()
      writing.current = false; if (alive.current) setBusy(false)
    }
  }
  const locked = busy || loading || !!readError
  const mixedAccounts = queryChoices.some(t => t.profileHint !== undefined)
  return <section ref={panelElement} className="sidebar-section duty-panel" aria-label="钉钉群值守">
    <div className="duty-section-head">
      <h3 className="sidebar-section-title">钉钉群值守</h3>
      {twins !== null && <button className="quiet" type="button" disabled={busy} onClick={() => {
        clearSearch(); setQueryChoices([]); setEditor(null); setAdd(!add); setError(""); setNotice(""); setScopeWarning(""); setShowHelp(false); setProfileChoice(null); setTwinChoice(""); setQuery("")
      }}>{add ? "收起" : "添加群"}</button>}
    </div>
    <p className="duty-hint">也可在对话里输入 <code>/值守 群名</code>{profiles && profiles.length > 1 ? <>，或用 <code>/值守 [账号名] 群名</code> 指定账号。</> : " 搜索群。"}</p>
    {loading && <span className="sidebar-status muted" role="status">正在读取群列表…</span>}
    {(readError || error) && <div className="sidebar-alert note warn" role="alert">
      {[readError, error].filter(Boolean).join(" ")} {onConnectDws && /DWS|钉钉.*(连接|登录|授权)/iu.test(readError + error) && <button type="button" className="quiet" onClick={onConnectDws}>在对话中检查钉钉连接</button>} <button type="button" className="quiet" disabled={loading || busy} onClick={() => { setError(""); void read() }}>刷新群列表</button>
    </div>}
    {notice && <p className="sidebar-status muted" role="status">{notice}</p>}
    {twins?.length === 0 && !add && <div className="inspector-card sidebar-empty muted">尚未值守钉钉群。添加群后，可为此 Agent 分别设置职责和响应方式。</div>}
    {add && <div className="inspector-card routine-form">
      {profiles !== undefined ? <>
        <label className="field"><span>钉钉账号</span><select value={selectedProfile?.id ?? ""} disabled={locked} onChange={e => {
          clearSearch(); if (selectedProfile && selectedProfile.id !== e.target.value) { setQuery(""); setQueryChoices([]) }
          setProfileChoice(e.target.value); setScopeWarning(""); setTwinChoice(""); setEditor(null); setError(""); setNotice("")
        }}>
          <option value="">{profiles.length ? "选择钉钉账号…" : "尚无已连接的账号"}</option>
          {profiles.map(p => <option key={p.id} value={p.id}>{dutyProfileLabel(p, profiles)}</option>)}
        </select></label>
        <div className="routine-actions"><button type="button" className="quiet" aria-expanded={showHelp} onClick={() => setShowHelp(!showHelp)}>连接另一个钉钉账号</button>
          <button type="button" className="quiet" disabled={locked} onClick={() => void read()}>刷新账号</button></div>
        {(showHelp || !profiles.length) && <p className="routine-detail-meta">{DWS_CONNECTION_HELP}</p>}
      </> : <p className="routine-detail-meta">当前引擎仅提供单账号值守，更新 VoxLoom 后可按钉钉账号选择。</p>}
      {scopeWarning && <p className="note warn" role="status">{scopeWarning}</p>}
      {queryChoices.length > 1 && <div className="duty-query-options" role="group" aria-label="对话中提到的群">
        {queryChoices.map(term => {
          return <button type="button" key={JSON.stringify([term.profileHint, term.query])} disabled={locked || (!mixedAccounts && !selectedTwin)}
            onClick={() => {
              if (mixedAccounts) chooseScopedTerm(term)
              else if (selectedTwin) { setQuery(term.query); void search(selectedTwin.id, term.query) }
            }}>{term.profileHint ? term.profileHint + " · " : ""}{term.query}</button>
        })}
      </div>}
      {canPickGroup && (availableTwins.length === 0 ? <>
        <strong>为此 Agent 创建值守分身</strong>
        <p className="routine-detail-meta">使用此 Agent 和{selectedProfile ? "「" + dutyProfileLabel(selectedProfile, profiles!) + "」" : "当前钉钉账号"}。创建后分身保持关闭，可先选群和设置职责。</p>
        <div className="routine-actions"><button type="button" disabled={locked} onClick={() => void change({ kind: "create", ...(selectedProfile ? { profileId: selectedProfile.id } : {}) }, "已创建分身，可以搜索要值守的群。")}>创建值守分身</button>{onConnectDws && <button type="button" className="quiet" onClick={onConnectDws}>在对话中检查钉钉连接</button>}</div>
      </> : <>
        {availableTwins.length > 1 && <label className="field"><span>选择值守分身</span><select value={selectedTwin?.id ?? ""} onChange={e => { clearSearch(); if (selectedTwin) setQueryChoices([]); setTwinChoice(e.target.value) }}>
          <option value="">选择分身…</option>{availableTwins.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select></label>}
        <form className="duty-search" onSubmit={e => { e.preventDefault(); if (!locked && !searching && selectedTwin && query.trim()) void search(selectedTwin.id, query) }}>
          <label className="field"><span>群名</span><input value={query} maxLength={512} onChange={e => { clearSearch(); setQuery(e.target.value) }} placeholder="搜索已连接账号中的钉钉群" /></label>
          <button type="submit" disabled={!selectedTwin || !query.trim() || locked || searching}>搜索群</button>
        </form>
        {searching && <p className="routine-detail-meta" role="status">正在搜索…</p>}
        {found && <>
          {!found.candidates.length && <p className="routine-detail-meta">没有匹配的群，请更换关键词。</p>}
          {!!found.candidates.length && <p className="routine-detail-meta">选择群后，新增的群默认暂停。</p>}
          {found.candidates.map(c => <div className="duty-candidate" key={c.id}><div><strong>{c.name}</strong>{c.hint && <p className="routine-detail-meta">{c.hint}</p>}</div>
            <button type="button" className="quiet" disabled={locked || !selectedTwin} aria-label={`添加 ${c.name}`} onClick={() => {
              if (selectedTwin) void change({ kind: "bind", twinId: selectedTwin.id, candidateId: c.id }, `已将「${c.name}」加入值守列表。`, clearSearch)
            }}>添加</button></div>)}
          {!found.complete && <p className="routine-detail-meta">搜索结果可能不全，可输入更完整的群名。</p>}
        </>}
      </>)}
    </div>}
    {twins?.map(twin => <div className="inspector-card" role="group" aria-label={accountLabel(twin) + " · " + twin.name} key={twin.id}>
      <div className="duty-twin-head"><div className="routine-row-main"><strong>{twin.name}</strong><span className="routine-row-sub">{accountLabel(twin)}</span><span className="routine-row-sub" title="分身总开关；关闭后，该分身的所有群停止值守。">
        {twin.enabled ? states[twin.state ?? ""] ?? "已启用，订阅状态未知" : "分身已暂停"} · {twin.groups.length} 个群
      </span></div><DutySwitch enabled={twin.enabled} disabled={locked} label={`${twin.enabled ? "暂停分身" : "启用分身"} ${twin.name}`} onClick={() => void change({
        kind: "toggleTwin", twinId: twin.id, expectedRevision: twin.revision, enabled: !twin.enabled,
      }, twin.enabled ? "已暂停此分身的所有群，群设置已保留。" : "已启用分身，将按各群的开关值守。")} /></div>
      {!twin.enabled && twin.groups.some(g => g.enabled && needsDutyAccess(g)) && <p className="sidebar-empty duty-warning">启用分身前，请检查 {twin.groups.filter(g => g.enabled && needsDutyAccess(g)).slice(0, 3).map(g => "「" + g.name + "」").join("、")} 等群的工作环境授权，或将其设为只观察。</p>}
      {!twin.groups.length && <div className="sidebar-empty muted">尚未添加群。</div>}
      <ul className="routine-list">{twin.groups.map(group => <li className={'routine-row' + (editor?.twinId === twin.id && editor.group.id === group.id ? ' is-selected' : '')} key={group.id}>
        <div className="routine-row-main"><button className="routine-row-title" type="button" disabled={busy} onClick={() => {
          setEditor({ twinId: twin.id, group }); setAdd(false); clearSearch(); setQueryChoices([]); setNotice(""); setError("")
        }}>{group.name}</button><span className="routine-row-sub">{!group.enabled ? "群已暂停 · " : !twin.enabled ? "等待启用分身 · " : ""}{dutySummary(group)}</span></div>
        <DutySwitch enabled={group.enabled} label={`${group.enabled ? "暂停" : "恢复"} ${group.name}`} disabled={locked} onClick={() => void change({
          kind: "configure", twinId: twin.id, groupId: group.id, expectedRevision: group.revision, patch: { enabled: !group.enabled },
        }, group.enabled ? `已暂停「${group.name}」，配置已保留。` : `已开启「${group.name}」${twin.enabled ? "。" : "；启用分身后开始值守。"}`)} />
      </li>)}</ul>
    </div>)}
    {editor && editorTwin && <DingTalkDutyEditor profileLabel={accountLabel(editorTwin)} key={JSON.stringify([editor.twinId, editor.group.id, editor.group.revision])} group={editor.group}
      stale={currentGroup?.revision !== editor.group.revision || !!readError} busy={busy || loading} onClose={() => setEditor(null)} onSave={patch => {
        void change({ kind: "configure", twinId: editor.twinId, groupId: editor.group.id, expectedRevision: editor.group.revision, patch },
          `已保存「${editor.group.name}」的群设置。`, () => setEditor(null))
      }} />}
  </section>
}
