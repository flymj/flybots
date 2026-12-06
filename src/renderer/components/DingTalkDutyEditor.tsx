import { useEffect, useRef, useState } from "react"
import type { DutyAction, DutyGroup } from "../../shared/dingtalk-duties.ts"

type Patch = Extract<DutyAction, { kind: "configure" }>["patch"]
type Role = "observe" | "monitor" | "mention" | "keyword" | "keywordOnly"

function groupRole(group: DutyGroup): Role {
  if (group.triggerAliases.length > 0 || group.aliasOverride === null) return group.defaultReceiver ? "keyword" : "keywordOnly"
  if (group.defaultReceiver) return "mention"
  return group.monitorEnabled ? "monitor" : "observe"
}

const labels: Record<Role, string> = {
  observe: "只观察", monitor: "按内容监测", mention: "收到 @ 时响应", keyword: "收到 @ 或触发词时响应", keywordOnly: "只响应触发词",
}

/** Uses effective trigger names so an inherited but empty list can be a passive observer. */
export function needsDutyAccess(group: DutyGroup): boolean {
  return !group.hostExecutionAuthorized && (group.defaultReceiver || group.monitorEnabled || group.triggerAliases.length > 0)
}

export function dutySummary(group: DutyGroup): string {
  const role = groupRole(group)
  const inheritedEmpty = group.aliasOverride === null && !group.triggerAliases.length
  const behavior = inheritedEmpty ? (group.defaultReceiver ? "收到 @ 时响应" : group.monitorEnabled ? "按内容监测" : "当前只观察（未设触发词）") : labels[role]
  const aliasPreview = group.triggerAliases.length > 0
    ? "触发词：" + group.triggerAliases.slice(0, 3).map(word => "@" + word).join("、") + (group.triggerAliases.length > 3 ? "…" : "")
    : ""
  return [
    needsDutyAccess(group) && "未授权工作环境（暂不响应）",
    behavior,
    aliasPreview,
    role !== "observe" && (!inheritedEmpty || group.monitorEnabled || group.defaultReceiver) && (group.replyMode === "approval" ? "发送前审批" : "自动发送"),
    role !== "monitor" && group.monitorEnabled && "内容监测",
  ].filter(Boolean).join(" · ")
}

export function DingTalkDutyEditor({ group, profileLabel, stale, busy, onSave, onClose }: { group: DutyGroup; profileLabel: string; stale: boolean; busy: boolean; onSave(patch: Patch): void; onClose(): void }) {
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => { form.current?.scrollIntoView?.({ block: "nearest" }) }, [])
  const originalRole = groupRole(group)
  const hasDefaultAliases = group.aliasOverride === null && group.triggerAliases.length > 0
  const inheritedEmpty = group.aliasOverride === null && group.triggerAliases.length === 0
  const [role, setRole] = useState(originalRole)
  const [instructions, setInstructions] = useState(group.instructions)
  const [aliases, setAliases] = useState(group.triggerAliases.join("、"))
  const [inherit, setInherit] = useState(group.aliasOverride === null)
  const [reply, setReply] = useState(group.replyMode)
  const [monitor, setMonitor] = useState(group.monitorEnabled)
  const [monitorAction, setMonitorAction] = useState(group.monitorAction)
  const [self, setSelf] = useState(group.selfTriggerEnabled)
  const [host, setHost] = useState(group.hostExecutionAuthorized)
  const [validation, setValidation] = useState("")
  const named = role === "keyword" || role === "keywordOnly"
  const monitoring = role === "monitor" || (role !== "observe" && monitor)
  const acceptsMention = role === "mention" || role === "keyword"
  const words = aliases.split(/[\s,，、]+/u).map(w => w.replace(/^@+/u, "")).filter(Boolean)
  const needsHostAuth = acceptsMention || monitoring || (named && (inherit ? group.triggerAliases.length > 0 : words.length > 0))
  const patch: Patch = {}
  if (instructions !== group.instructions) patch.instructions = instructions
  if (reply !== group.replyMode) patch.replyMode = reply
  if (monitoring !== group.monitorEnabled) patch.monitorEnabled = monitoring
  if (monitorAction !== group.monitorAction) patch.monitorAction = monitorAction
  if (self !== group.selfTriggerEnabled) patch.selfTriggerEnabled = self
  if (host !== group.hostExecutionAuthorized) patch.hostExecutionAuthorized = host
  if (acceptsMention !== group.defaultReceiver) patch.defaultReceiver = acceptsMention
  // Preserve inherited trigger names on unrelated edits. A newly selected passive role explicitly opts out of future defaults.
  if (role !== originalRole || (named && (aliases !== group.triggerAliases.join("、") || inherit !== (group.aliasOverride === null)))) {
    const override = named ? (inherit ? null : words) : []
    if (JSON.stringify(override) !== JSON.stringify(group.aliasOverride)) patch.aliasOverride = override
  }
  function changeRole(value: Role) {
    setRole(value)
    if (value === "observe") setMonitor(false)
  }
  const authFields = <>
    <label className="duty-option"><input type="checkbox" checked={host} onChange={e => setHost(e.target.checked)} />允许访问此 Agent 的本地工作环境</label>
    <p className="routine-detail-meta">开启后，本群任务可以本人在引擎机器上的身份运行，可能访问个人文件、已登录的工具及本地凭据。请仅授权信任的群。</p>
  </>
  return <form ref={form} className="inspector-card routine-form duty-editor" aria-label={group.name + " 群设置"} onSubmit={event => {
    event.preventDefault()
    if (stale || busy) return
    if (named && !inherit && (words.length === 0 || words.length > 8 || new Set(words.map(w => w.normalize("NFC").toLowerCase())).size !== words.length || words.some(w => !/^[\p{L}\p{N}_-]{1,32}$/u.test(w)))) {
      setValidation("请输入 1 至 8 个不重复的触发词。每个最多 32 个字，只可含文字、数字、下划线和短横线（不需要带 @）。"); return
    }
    if (monitoring && !instructions.trim()) { setValidation("请在群内职责中写明要关注的消息和介入条件。"); return }
    if (Object.keys(patch).length) onSave(patch)
  }} onInput={() => setValidation("")}>
    <div className="routine-form-head"><strong>{group.name}</strong><button type="button" className="quiet" disabled={busy} onClick={onClose}>关闭</button></div>
    <p className="routine-detail-meta">钉钉组织 · {profileLabel}</p>
    <label className="field"><span>参与方式</span><select value={role} onChange={e => changeRole(e.target.value as Role)}>
      {(Object.keys(labels) as Role[]).map(value => <option key={value} value={value}>{labels[value]}</option>)}
    </select></label>
    {acceptsMention && !group.defaultReceiver && <p className="note warn">保存后，此分身会接替同一组织内此钉钉身份在本群原先接收 @ 的分身。</p>}
    {role === "observe" && <p className="routine-detail-meta">保留群聊上下文，不因 @、触发词或内容监测启动任务。</p>}
    {named && <>
      {hasDefaultAliases && <label className="duty-option"><input type="checkbox" checked={inherit} onChange={e => setInherit(e.target.checked)} />沿用分身默认触发词（当前：{group.triggerAliases.join("、")}）</label>}
      {(!inherit || inheritedEmpty) && <label className="field"><span>触发词</span><input value={aliases} onChange={e => {
        const next = e.target.value
        setAliases(next)
        if (inheritedEmpty) setInherit(!next.trim())
      }} placeholder="例如 SLA、小飞（群里发 @SLA 触发）" /></label>}
      <p className="routine-detail-meta">
        {hasDefaultAliases && inherit
          ? "取消勾选可为本群单独设定触发词。群里发 @触发词 即可响应。"
          : inheritedEmpty && inherit
            ? role === "keywordOnly"
              ? "请填写本群触发词（用顿号、逗号或空格分隔，不用带 @），群里发 @触发词 即可响应；留空且未开启内容监测时不会触发。"
              : "选填，用顿号、逗号或空格分隔（不用带 @）。群里发 @触发词（如 @SLA）即可响应；如需响应不带 @ 的普通消息，请开启下方内容监测。"
            : "用顿号、逗号或空格分隔（不用带 @）。群里发 @触发词（如 @SLA）即可响应。"}
      </p>
    </>}
    <p className="routine-detail-meta">职责只在这个群生效。群消息使用此组织内已授权的钉钉身份发送。</p>
    <label className="field"><span>群内职责</span><textarea rows={3} maxLength={4000} value={instructions} onChange={e => setInstructions(e.target.value)} placeholder="例如：值班工程师。跟踪阻塞问题，记录负责人和下一步。" /></label>
    {role !== "observe" && <>
      <label className="field"><span>群消息发送</span><select value={reply} onChange={e => setReply(e.target.value as DutyGroup["replyMode"])}>
        <option value="approval">发送前审批</option><option value="automatic">自动发送</option>
      </select></label>
      {reply === "approval" && <p className="routine-detail-meta">每次回复先生成草稿，直接在 Flybots 待审批卡片或“变更”页批准、修改或拒绝后才会发到群里（且 dws 直接发消息会被物理门禁拦截）。</p>}
      {role !== "monitor" && <label className="duty-option"><input type="checkbox" checked={monitor} onChange={e => setMonitor(e.target.checked)} />监测符合职责的普通群消息</label>}
      {monitoring && <label className="field"><span>监测命中后</span><select value={monitorAction} onChange={e => setMonitorAction(e.target.value as DutyGroup["monitorAction"])}>
        <option value="owner">私下提醒我</option><option value="group">在群里回应</option><option value="prompt">按群内职责判断</option>
      </select></label>}
      <label className="duty-option"><input type="checkbox" checked={self} onChange={e => setSelf(e.target.checked)} />允许自己发送的消息触发任务</label>
    </>}
    {(role !== "observe" || needsHostAuth || host) ? <div className={needsHostAuth && !host ? "duty-auth-box is-required" : "duty-auth-box"}>
      {needsHostAuth && !host && <p className="note warn">必须勾选下方授权，否则分身不会在此群响应任何消息（或将参与方式改为“只观察”）。</p>}
      {authFields}
    </div> : <details><summary>高级设置</summary>
      <label className="duty-option"><input type="checkbox" checked={self} onChange={e => setSelf(e.target.checked)} />允许自己发送的消息触发任务</label>
      {authFields}
    </details>}
    {stale && <p className="note warn" role="alert">群设置已更新，请关闭后重新打开，再核对修改。</p>}
    {validation && <p className="note warn" role="alert">{validation}</p>}
    <div className="routine-actions"><button type="submit" className="primary" disabled={busy || stale || !Object.keys(patch).length}>保存群设置</button></div>
  </form>
}
