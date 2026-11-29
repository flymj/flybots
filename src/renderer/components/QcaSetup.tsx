import { useEffect, useState } from "react"
import { QCA_COLLABORATION_TOOLS } from "../../shared/qca-collaboration-tools.ts"
import type { QcaCatalog, QcaRegion } from "../../shared/ipc.ts"
import type { BotView } from "../../shared/model.ts"

export function QcaSetupForm({ onConnected, busy, setBusy, suggestedName, suggestedPurpose, onClose }: { onConnected(bot: BotView): void | Promise<void>; busy: boolean; setBusy(value: boolean): void; suggestedName?: string; suggestedPurpose?: string | undefined; onClose(): void }) {
  const [catalog, setCatalog] = useState<(QcaCatalog & { region: QcaRegion }) | null>(null)
  const [reload, setReload] = useState(0)
  const [error, setError] = useState("")
  const [template, setTemplate] = useState("")
  const [identity, setIdentity] = useState("")
  const [environment, setEnvironment] = useState("")
  const [name, setName] = useState(suggestedName ?? "")
  const [purpose, setPurpose] = useState(suggestedPurpose ?? "")
  const [manageCloud, setManageCloud] = useState(false)
  const [connected, setConnected] = useState<BotView | null>(null)
  const [example, setExample] = useState("")
  const [region, setRegion] = useState<QcaRegion | "">("")
  const [needsPat, setNeedsPat] = useState(false)
  const [openingChat, setOpeningChat] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [submission, setSubmission] = useState(() => crypto.randomUUID())
  useEffect(() => {
    let active = true
    setCatalog(null)
    setError("")
    setNeedsPat(false)
    void window.flybots.qcaCatalog(region ? { region } : {}).then(result => {
      if (!active) return
      if (!result.ok) { setNeedsPat(result.error.code === "qca_credential_required"); setError(result.error.message); return }
      setCatalog(result.value)
      setTemplate(suggestedName !== undefined ? "" : result.value.templates[0]?.id ?? "")
      setIdentity(result.value.identities[0]?.id ?? "")
      setEnvironment(result.value.environments[0]?.id ?? "")
    })
    return () => { active = false }
  }, [reload, region, suggestedName])
  useEffect(() => window.flybots.onSecureEnded(ended => {
    if (ended.botId !== "flybots-qca" || (region && ended.changeId !== `qca-pat-${region}`)) return
    setWaiting(false)
    if (ended.status === "applied") setReload(value => value + 1)
    else setError("授权未完成。可以重新打开安全输入窗。")
  }), [region])
  const refresh = () => setReload(value => value + 1)
  const options = (rows: QcaCatalog["templates"]) => rows.map(row => <option key={row.id} value={row.id}>{row.name}</option>)
  const ready = catalog !== null && !needsPat
  const selectedDescription = catalog?.templates.find(row => row.id === template)?.description
  const openChat = async (bot: BotView) => {
    setBusy(true)
    setOpeningChat(true)
    try { await onConnected(bot) } finally { setOpeningChat(false); setBusy(false) }
  }
  if (connected !== null) return <div className="qca-form">
    <p role="status">已连接 {connected.name}。可以在 Flybots 群聊的成员列表中添加这位助手，用 @ 提及它。</p>
    <p className="qca-hint">{connected.qcaGroupOnly
      ? "该模板支持群内文字回复。要让它在私聊中调用本机助手，请在 Qoder 配置兼容的 flybots_agent_call 和 flybots_ask_caller 工具，然后重新连接。"
      : "已验证模板的私聊协作工具。在 Flybots 打开这位助手的对话后，可以请它调用本机助手。协作授权通过系统窗口确认。"}</p>
    {connected.qcaGroupOnly && <details>
      <summary>查看需要在 Qoder 添加的工具</summary>
      <p className="qca-hint">保留模板现有工具，将下面两个自定义工具添加到模板的 tools 列表。保存模板后，在 Flybots 重新连接同一运行身份。</p>
      <textarea readOnly rows={8} aria-label="Qoder 自定义工具 JSON" onFocus={event => event.currentTarget.select()}
        value={JSON.stringify(QCA_COLLABORATION_TOOLS.filter(tool => tool.type === "custom"), null, 2)} />
    </details>}
    <div className="qca-actions"><button type="button" className="primary" disabled={busy} onClick={() => { void openChat(connected) }}>{openingChat ? "正在打开助手…" : "打开助手"}</button></div>
  </div>
  return <form className="qca-form" onSubmit={async event => {
    event.preventDefault()
    if (!ready || busy) return
    setBusy(true)
    setError("")
    try {
      if (!catalog) return
      const choice = { region: catalog.region, ...(manageCloud ? { managedQca: true as const } : {}) }
      const result = await window.flybots.setupQca(template ? { ...choice, template, identity } : { ...choice, identity, name: name.trim(), environment, submission, ...(purpose.trim() ? { purpose: purpose.trim(), ...(example.trim() ? { example: example.trim() } : {}) } : {}) })
      if (result.ok) {
        if (manageCloud) setConnected(result.value)
        else { setOpeningChat(true); await onConnected(result.value) }
      }
      else { setNeedsPat(result.error.code === "qca_credential_required"); setError(result.error.message) }
    } finally { setOpeningChat(false); setBusy(false) }
  }}>
    <div className="qca-account">
      <span className="qca-account-status" role="status"><i className={ready ? "dot dot-ok" : "dot"} aria-hidden="true" />
        {ready ? "Qoder 账号已连接" : needsPat ? "等待账号授权" : error ? "连接未就绪" : "正在连接 Qoder…"}
      </span>
      <label className="qca-region">区域<select disabled={busy || waiting} value={region} onChange={event => {
        setCatalog(null); setRegion(event.target.value as QcaRegion | ""); setSubmission(crypto.randomUUID())
      }}>
        <option value="">{catalog ? (catalog.region === "cn" ? "中国（默认）" : "Global（默认）") : "默认区域"}</option>
        <option value="global">Global</option><option value="cn">中国</option>
      </select></label>
    </div>
    {ready && <>
      <div role="group" aria-label="添加方式" className="qca-mode">
        <button type="button" disabled={busy} aria-pressed={!template} onClick={() => setTemplate("")}>创建新助手</button>
        <button type="button" disabled={busy || !catalog.templates.length} aria-pressed={Boolean(template)} onClick={() => setTemplate(catalog.templates[0]?.id ?? "")}>连接已有助手</button>
      </div>
      {template
        ? <label className="qca-field">Qoder 模板<select disabled={busy} value={template} onChange={event => setTemplate(event.target.value)}>{options(catalog.templates)}</select></label>
        : <label className="qca-field">助手名称<input type="text" disabled={busy} required maxLength={80} placeholder="为助手取个名字" value={name} onChange={event => { setName(event.target.value); setSubmission(crypto.randomUUID()) }} /></label>}
      {template && selectedDescription && <p className="qca-hint">{selectedDescription}</p>}
      {!template && <>
        <label className="qca-field">公开用途<input type="text" disabled={busy} maxLength={512} placeholder="例如从周报中识别风险和待办" value={purpose} onChange={event => { setPurpose(event.target.value); setSubmission(crypto.randomUUID()) }} /></label>
        {purpose.trim() && <label className="qca-field">示例问法<input type="text" disabled={busy} maxLength={512} placeholder="例如这份周报里有哪些风险？" value={example} onChange={event => { setExample(event.target.value); setSubmission(crypto.randomUUID()) }} /></label>}
      </>}
      <div className="qca-runtime">
        <label className="qca-field">运行身份<select disabled={busy} value={identity} onChange={event => setIdentity(event.target.value)}>{options(catalog.identities)}</select></label>
        {!template && <label className="qca-field">云环境<select disabled={busy} value={environment} onChange={event => { setEnvironment(event.target.value); setSubmission(crypto.randomUUID()) }}>{options(catalog.environments)}</select></label>}
      </div>
      <label className="qca-field"><span><input type="checkbox" checked={manageCloud} disabled={busy} onChange={event => { setManageCloud(event.target.checked); setSubmission(crypto.randomUUID()) }} /> 启用 Flybots 群聊与助手协作</span></label>
      {template && manageCloud && <p className="qca-hint">连接时会检查此模板已有的协作工具，保留它在 Qoder 中的设置和会话。</p>}
      {!identity && <p className="qca-warning" role="alert">请先在 Qoder 启用运行身份，然后刷新列表。</p>}
      {!template && !environment && <p className="qca-warning" role="alert">请先在 Qoder 创建云环境，然后刷新列表。</p>}
      <p className="qca-hint">{suggestedName !== undefined ? "连接后，助手会加入左侧列表，并自动收到一条验证消息。" : "连接后，可以在左侧列表打开助手对话。"}</p>
    </>}
    {needsPat && <p className="qca-hint">从 Qoder 获取个人访问令牌（PAT），在独立安全窗口中输入。同一区域下次可直接复用。</p>}
    {error && <p role="alert" className="qca-warning">{error}</p>}
    <div className="qca-footer">
      {(error || catalog) && <button type="button" className="qca-refresh" disabled={busy || waiting} onClick={refresh}>刷新列表</button>}
      <div className="qca-actions">
        <button type="button" disabled={busy} onClick={onClose}>取消</button>
        {needsPat && <button className="primary" type="button" disabled={waiting} onClick={async () => {
          setWaiting(true)
          const result = await window.flybots.qcaCredential(region ? { region } : {})
          if (!result.ok || result.value.status === "busy") {
            setWaiting(false)
            setError(result.ok ? "请先完成已打开的安全请求，再重试。" : result.error.message)
          }
        }}>{waiting ? "等待安全输入…" : "授权 Qoder 账号"}</button>}
        {ready && <button type="submit" className="primary" disabled={busy || !identity || (!template && (!name.trim() || !environment))}>
          {openingChat ? "正在打开助手…" : busy ? "正在连接…" : template ? "连接助手" : "创建并连接"}
        </button>}
      </div>
    </div>
  </form>
}
