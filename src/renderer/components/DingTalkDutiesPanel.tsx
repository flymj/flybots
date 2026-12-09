import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import type { DutyAction, DutyGroup, DutyResult, DutyTwin } from "../../shared/dingtalk-duties.ts"
import { dutyProfileLabel, hasDutyOrganizationName, resolveDutyProfile, scopeDutyTwins, DWS_CONNECTION_HELP } from "../state/dingtalk-duty-profiles.ts"
import type { DutySearch, DutySearchTerm } from "../state/dingtalk-duty-request.ts"
import { DingTalkDwsRecovery } from "./DingTalkDwsRecovery.tsx"
import { DingTalkDutyEditor, dutySummary, needsDutyAccess } from "./DingTalkDutyEditor.tsx"

export interface DutyPanelProps {
  botId: string
  agentId: string
  ownerAccountId: string
  onRequestHandled?: ((nonce: number) => void) | undefined
  refreshKey?: number
  request?: (DutySearch & { nonce: number }) | undefined
}

class DutyAccessError extends Error {}
const accessFailure = new Set(["account_changed", "dws_profile_catalog_changed", "duty_profile_catalog_invalid", "duty_profiles_unsupported", "dws_identity_unavailable", "dws_organization_discovery_failed", "unauthorized", "forbidden", "scope_required", "not_granted", "management_required"])
const states: Readonly<Record<string, string>> = { stopped: "已停止", connecting: "连接中", ready: "群消息订阅就绪", degraded: "连接异常", held: "等待恢复" }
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
function DutyPanel({ botId, ownerAccountId, agentId, refreshKey, request, onRequestHandled }: DutyPanelProps) {
  const [listing, setListing] = useState<Listing | null>(null)
  const twins = listing?.twins ?? null
  const native = listing?.organizationDirectory === "native"
  const catalog = native ? listing.profiles : undefined
  const profiles = useMemo(() => catalog?.filter(hasDutyOrganizationName), [catalog])
  const unnamed = catalog?.some(entry => !hasDutyOrganizationName(entry)) ?? false
  const usable = profiles?.filter(p => !profiles.some(other => other.id !== p.id && other.label === p.label)).length ?? 0
  const unavailable = native ? listing.unavailableOrganizations : undefined
  const unavailableLabels = useMemo(() => [...new Set(unavailable?.map(p => p.label) ?? [])], [unavailable])
  const partial = native && (listing.organizationCatalogIncomplete === true || !!unavailable?.length)
  const incomplete = partial || unnamed
  const [profileChoice, setProfileChoice] = useState<string | null>(null)
  const [scopeWarning, setScopeWarning] = useState("")
  const [showHelp, setShowHelp] = useState(false)
  const profileScope = useRef<string | undefined>(undefined)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const [readError, setReadError] = useState("")
  const [notice, setNotice] = useState("")
  const [refreshNotice, setRefreshNotice] = useState("")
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
  const selectedProfile = profiles?.find(p => p.id === profileChoice) ?? (profileChoice === null && !incomplete && profiles?.length === 1 ? profiles[0] : undefined)
  const availableTwins = scopeDutyTwins(twins ?? [], profiles, profileChoice, incomplete)
  const selectedTwin = availableTwins.find(t => t.id === twinChoice) ?? (availableTwins.length === 1 ? availableTwins[0] : undefined)
  const canPickGroup = selectedProfile !== undefined || (!native && !!twins?.length && profileChoice === null)
  const organizationLabel = (twin: DutyTwin) => {
    const profile = profiles?.find(p => p.id === twin.profileId)
    return profile ? dutyProfileLabel(profile) : native ? "组织名未验证" : "组织未验证（旧版引擎）"
  }
  const twinLabel = (twin: DutyTwin) => {
    const peers = native ? (twins ?? []).filter(t => t.profileId === twin.profileId) : (twins ?? [])
    return peers.length > 1 ? `值守分身 ${peers.findIndex(t => t.id === twin.id) + 1}` : "值守分身"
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
  const read = useCallback(async (manual = false) => {
    const seq = ++reading.current
    setRefreshNotice("")
    if (manual) { setError(""); setNotice("") }
    setLoading(true)
    try {
      const result = await call(manual ? {kind:"list",refresh:true} : {kind:"list"})
      if (result.kind !== "list") throw Error("引擎未返回群列表，请刷新。")
      if (!alive.current || seq !== reading.current) return
      const nextScope = JSON.stringify([result.organizationDirectory, result.organizationCatalogIncomplete === true, [...new Set(result.unavailableOrganizations?.map(p => p.label) ?? [])].sort(), result.profiles?.map(p => [p.id, p.label]).sort(([a], [b]) => a!.localeCompare(b!)) ?? null])
      if (profileScope.current !== undefined && profileScope.current !== nextScope) {
        // Re-auth and profile removal invalidate search handles, active editors, and all in-flight UI replies.
        ++authority.current; ++searchSeq.current
        setProfileChoice(""); setTwinChoice(""); setEditor(null); setFound(null); setQueryChoices([]); setQuery(""); setSearching(false); setError(""); setNotice("")
        setScopeWarning("此引擎的钉钉组织或其授权已变化，请重新核对并选择。")
      }
      profileScope.current = nextScope
      setListing(result); setReadError("")
      if (manual) {
        const available = result.profiles?.filter(p => hasDutyOrganizationName(p) && !result.profiles?.some(other => other.id !== p.id && other.label === p.label)).length ?? 0
        setRefreshNotice(result.organizationDirectory !== "native" ? "群列表已刷新。" : `组织已刷新，${available} 个可选组织。`)
      }
      setEditor(previous => previous && !result.twins.some(t => t.id === previous.twinId && t.groups.some(g => g.id === previous.group.id)) ? null : previous)
      return true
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
    const scope = resolveDutyProfile(profiles, term.profileHint, incomplete, unavailable)
    setProfileChoice(scope.choice); setScopeWarning(scope.warning); setTwinChoice("")
    const matches = scopeDutyTwins(twins ?? [], profiles, scope.choice, incomplete)
    if (term.query.trim() && matches.length === 1) void search(matches[0]!.id, term.query)
  }, [twins, profiles, incomplete, unavailable, search])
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
  const mixedOrganizations = queryChoices.some(t => t.profileHint !== undefined)
  const connectionHelpInError = !(add && profiles !== undefined) && /DWS|钉钉.*(连接|登录|授权)/iu.test(readError + error)
  const connectionHelp = connectionHelpInError && <div>
    <button type="button" className="quiet" aria-expanded={showHelp} onClick={() => setShowHelp(!showHelp)}>查看组织连接说明</button>
    {showHelp && <p className="routine-detail-meta">{DWS_CONNECTION_HELP}</p>}
  </div>
  return <section ref={panelElement} className="sidebar-section duty-panel" aria-label="钉钉群值守">
    <div className="duty-section-head">
      <h3 className="sidebar-section-title">钉钉群值守</h3>
      {twins !== null && <button className="duty-button" type="button" aria-expanded={add} disabled={busy} onClick={() => {
        clearSearch(); setQueryChoices([]); setEditor(null); setAdd(!add); setError(""); setNotice(""); setScopeWarning(""); setShowHelp(false); setProfileChoice(null); setTwinChoice(""); setQuery("")
      }}>{add ? "收起" : "添加群"}</button>}
    </div>
    <p className="duty-hint">也可在对话里输入 <code>/值守 群名</code>{profiles && profiles.length > 1 ? <>，或用 <code>/值守 [组织名] 群名</code> 指定组织。</> : " 搜索群。"}</p>
    <div className="inspector-card duty-verification" role="group" aria-label="组织验证">
      <div className="duty-verification-head">
        <div>
          <h4>组织验证</h4>
          <p role="status">{loading ? "正在读取组织和群列表…" : refreshNotice || (readError ? (listing ? "显示上次读取的组织状态" : "组织状态暂不可用") : native ? `${usable} 个可搜索组织` : "当前引擎未提供组织验证")}</p>
        </div>
        <button type="button" className="duty-button" disabled={loading || busy} onClick={() => void read(true)}>刷新组织</button>
      </div>
      {readError && <p className="duty-verification-message is-warning" role="alert">{readError}</p>}
      {readError && connectionHelp}
      {!readError && incomplete && !unavailable?.length && <p className="duty-verification-message" role="status">{partial
        ? "引擎未返回完整的组织验证结果，请诊断后刷新。"
        : "部分历史连接没有已验证的组织名。已有群可继续管理，请检查 DWS 组织授权后刷新。"}</p>}
      <DingTalkDwsRecovery key={authority.current} call={call} refresh={() => read(true)} blocked={loading || busy} unavailable={unavailable} />
    </div>
    {error && <div className="sidebar-alert note warn" role="alert">
      {error} <button type="button" className="quiet" disabled={loading || busy} onClick={() => { setError(""); void read() }}>刷新群列表</button>
      {!readError && connectionHelp}
    </div>}
    {notice && <p className="sidebar-status muted" role="status">{notice}</p>}
    {twins?.length === 0 && !add && !incomplete && <div className="inspector-card sidebar-empty muted">尚未值守钉钉群。添加群后，可为此 Agent 分别设置职责和响应方式。</div>}
    {add && <div className="inspector-card routine-form">
      {profiles !== undefined ? <>
        <label className="field"><span>钉钉组织</span><select value={selectedProfile?.id ?? ""} disabled={locked} onChange={e => {
          clearSearch(); if (selectedProfile && selectedProfile.id !== e.target.value) { setQuery(""); setQueryChoices([]) }
          setProfileChoice(e.target.value); setScopeWarning(""); setTwinChoice(""); setEditor(null); setError(""); setNotice("")
        }}>
          <option value="">{profiles.length ? "选择钉钉组织…" : incomplete ? "暂未能验证组织" : "本机未列出可选的钉钉组织"}</option>
          {profiles.map(p => <option key={p.id} value={p.id} disabled={profiles.some(other => other.id !== p.id && other.label === p.label)}>{dutyProfileLabel(p)}</option>)}
          {!!unavailableLabels.length && <optgroup label="本机已记录，暂不可搜索" disabled>{unavailableLabels.map(label => <option key={label} disabled value="">{label}</option>)}</optgroup>}
        </select></label>
        {!!profiles.length && <p className="routine-detail-meta">搜索只使用所选组织的 DWS 连接。钉钉服务会在搜索时检查群访问权限。</p>}
        {profiles.some((p, i) => profiles.findIndex(other => other.label === p.label) !== i) && <p className="note warn">发现同名组织，无法核实这些选项。请检查 DWS 的组织授权后刷新。</p>}
        <div className="routine-actions"><button type="button" className="quiet" aria-expanded={showHelp} onClick={() => setShowHelp(!showHelp)}>查看组织连接说明</button></div>
        {(showHelp || !profiles.length) && <p className="routine-detail-meta">{DWS_CONNECTION_HELP}</p>}
      </> : <p className="routine-detail-meta">此引擎无法核实钉钉组织名。仍可管理已有分身并搜索其已连接的群。请更新此引擎后再选择组织或创建分身。</p>}
      {scopeWarning && <p className="note warn" role="status">{scopeWarning}</p>}
      {queryChoices.length > 1 && <div className="duty-query-options" role="group" aria-label="对话中提到的群">
        {queryChoices.map(term => {
          return <button type="button" key={JSON.stringify([term.profileHint, term.query])} disabled={locked || (!mixedOrganizations && !selectedTwin)}
            onClick={() => {
              if (mixedOrganizations) chooseScopedTerm(term)
              else if (selectedTwin) { setQuery(term.query); void search(selectedTwin.id, term.query) }
            }}>{term.profileHint ? (profiles?.some(p => p.label === term.profileHint) ? term.profileHint : "组织未确认") + " · " : ""}{term.query}</button>
        })}
      </div>}
      {canPickGroup && (availableTwins.length === 0 ? <>
        <strong>为此 Agent 创建值守分身</strong>
        <p className="routine-detail-meta">使用此 Agent，值守组织为{selectedProfile ? "「" + dutyProfileLabel(selectedProfile) + "」" : "当前钉钉连接"}。创建后分身保持关闭，可先选群和设置职责。</p>
        <div className="routine-actions"><button type="button" disabled={locked} onClick={() => void change({ kind: "create", ...(selectedProfile ? { profileId: selectedProfile.id } : {}) }, "已创建分身，可以搜索要值守的群。")}>创建值守分身</button></div>
      </> : <>
        {availableTwins.length > 1 && <label className="field"><span>选择值守分身</span><select value={selectedTwin?.id ?? ""} onChange={e => { clearSearch(); if (selectedTwin) setQueryChoices([]); setTwinChoice(e.target.value) }}>
          <option value="">选择分身…</option>{availableTwins.map(t => <option key={t.id} value={t.id}>{twinLabel(t)} · {t.groups.length} 个群</option>)}
        </select></label>}
        <form className="duty-search" onSubmit={e => { e.preventDefault(); if (!locked && !searching && selectedTwin && query.trim()) void search(selectedTwin.id, query) }}>
          <label className="field"><span>群名</span><input value={query} maxLength={512} onChange={e => { clearSearch(); setQuery(e.target.value) }} placeholder="输入钉钉群名或关键词" /></label>
          <button type="submit" disabled={!selectedTwin || !query.trim() || locked || searching}>搜索群</button>
        </form>
        {searching && <p className="routine-detail-meta" role="status">正在搜索…</p>}
        {found && <>
          {found.complete && !found.candidates.length && <p className="routine-detail-meta" role="status">搜索完成，没有匹配的群。请核对组织或更换关键词。</p>}
          {!!found.candidates.length && <p className="routine-detail-meta">选择群后，新增的群默认暂停。</p>}
          {found.candidates.map(c => <div className="duty-candidate" key={c.id}><div><strong>{c.name}</strong>{c.hint && <p className="routine-detail-meta">{c.hint}</p>}</div>
            <button type="button" className="quiet" disabled={locked || !selectedTwin} aria-label={`添加 ${c.name}`} onClick={() => {
              if (selectedTwin) void change({ kind: "bind", twinId: selectedTwin.id, candidateId: c.id }, `已将「${c.name}」加入值守列表。`, clearSearch)
            }}>添加</button></div>)}
          {!found.complete && <p className="note warn" role="status">{found.candidates.length ? "仅显示部分结果。" : "本次搜索未完成，无法确定是否有匹配的群。"} 请重试或输入更完整的群名。</p>}
        </>}
      </>)}
    </div>}
    {twins?.map(twin => <div className="inspector-card" role="group" aria-label={organizationLabel(twin) + " · " + twinLabel(twin)} key={twin.id}>
      <div className="duty-twin-head"><div className="routine-row-main"><strong>{organizationLabel(twin)}</strong><span className="routine-row-sub">{twinLabel(twin)}</span><span className="routine-row-sub" title="分身总开关；关闭后，该分身的所有群停止值守。">
        {twin.enabled ? states[twin.state ?? ""] ?? "已启用，订阅状态未知" : "分身已暂停"} · {twin.groups.length} 个群
      </span></div><DutySwitch enabled={twin.enabled} disabled={locked} label={`${twin.enabled ? "暂停分身" : "启用分身"} ${organizationLabel(twin)} · ${twinLabel(twin)}`} onClick={() => void change({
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
    {editor && editorTwin && <DingTalkDutyEditor profileLabel={organizationLabel(editorTwin)} key={JSON.stringify([editor.twinId, editor.group.id, editor.group.revision])} group={editor.group}
      stale={currentGroup?.revision !== editor.group.revision || !!readError} busy={busy || loading} onClose={() => setEditor(null)} onSave={patch => {
        void change({ kind: "configure", twinId: editor.twinId, groupId: editor.group.id, expectedRevision: editor.group.revision, patch },
          `已保存「${editor.group.name}」的群设置。`, () => setEditor(null))
      }} />}
  </section>
}
