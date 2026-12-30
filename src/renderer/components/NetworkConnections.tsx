import { useId, useState } from "react"
import { builtinAgentIcon } from "../../shared/agent-icons.ts"
import type { A2aMigrateOutcome, AgentView, BotTestResult, BotView, SettingsView } from "../../shared/model.ts"
import { checkBotForm, describeCapabilities, describeTest } from "../state/bot-form.ts"
import { AgentAvatar } from "./AgentAvatar.tsx"
import { FeedbackLine, Pill, RemoveButton, SettingsDetails, SettingsGroup, SettingsRow, type Feedback } from "./SettingsKit.tsx"

interface Props {
  imported: readonly AgentView[]
  external: readonly BotView[]
  legacy: readonly BotView[]
  keyStorage: SettingsView["keyStorage"] | undefined
  /** The engine takes over connections Flybots kept itself. */
  canMigrate: boolean
  busy: boolean
  onChanged(): Promise<void>
  onAgentsChanged?: (() => void) | undefined
  onOpenBot?: ((id: string, ref?: string) => void) | undefined
  onImport?: (() => void) | undefined
}

/** 已添加: other people's Agents this app can talk to. */
export function NetworkConnections({ imported, external, legacy, keyStorage, canMigrate, busy: blocked, onChanged, onAgentsChanged, onOpenBot, onImport }: Props) {
  const [working, setWorking] = useState(false)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [migrated, setMigrated] = useState<A2aMigrateOutcome | null>(null)
  const busy = blocked || working

  const paste = async (): Promise<void> => {
    setWorking(true); setFeedback(null)
    const result = await window.flybots.importA2a()
    setWorking(false)
    if (!result.ok) { setFeedback({ tone: "warn", text: result.error.message }); return }
    setFeedback({ tone: "ok", text: `已添加“${result.value.name}”，可以测试连接或打开会话。` })
    await onChanged()
  }
  const migrate = async (): Promise<void> => {
    setWorking(true); setFeedback(null); setMigrated(null)
    const result = await window.flybots.migrateLegacyA2a("voxloom")
    setWorking(false)
    if (!result.ok) { setFeedback({ tone: "warn", text: result.error.message }); return }
    setMigrated(result.value)
    await onChanged()
    onAgentsChanged?.()
  }
  const row = (bot: BotView) => <ConnectionRow key={bot.id} bot={bot} onChanged={onChanged} onProblem={(text) => setFeedback(text === null ? null : { tone: "warn", text })} onOpen={onOpenBot && (() => onOpenBot(bot.id))} />
  return <>
    <FeedbackLine feedback={feedback} />
    {migrated !== null && <div className={`settings-banner${migrated.failed.length > 0 ? " warn" : ""}`} role="status">
      已迁移 {migrated.migrated} 个 Agent。{migrated.failed.length > 0 && `另外 ${migrated.failed.length} 个没有成功，原来的连接还在：${migrated.failed.map((item) => `${item.name}（${item.reason}）`).join("、")}`}
    </div>}
    <SettingsGroup title="别人的 Agent" hint="导入的 Agent 走统一中转，对方换 IP 也不影响使用；不需要时可直接移除。" action={<div className="settings-actions">
      {onImport && <button type="button" className="primary" disabled={busy} onClick={onImport}>导入 Agent…</button>}
    </div>}>
      {keyStorage === "unavailable" && <p className="settings-note note warn">系统的密钥存储不可用。请先解锁钥匙串，再粘贴链接。</p>}
      {imported.length + external.length === 0 && <p className="settings-note">还没有添加别人的 Agent。点「导入 Agent…」或侧边栏「粘贴名片」即可添加。</p>}
      {imported.map((agent) => <ImportedAgentRow key={agent.ref} agent={agent} busy={busy} onOpenBot={onOpenBot} onChanged={onChanged} onAgentsChanged={onAgentsChanged} onProblem={(text) => setFeedback(text === null ? null : { tone: "warn", text })} />)}
      {external.map(row)}
      {external.length > 0 && canMigrate && <SettingsRow title="改由 VoxLoom 管理" detail={`把 ${external.length} 个直连的 Agent 连同密钥一起迁移过去。`} control={<button type="button" disabled={busy} onClick={() => void migrate()}>{working ? "正在迁移…" : "迁移"}</button>} />}
    </SettingsGroup>
    {legacy.length > 0 && <SettingsGroup title="旧版的本机 CLI 连接" hint="现在任何 VoxLoom Agent 都能在“模型”里直接选用本机的 CLI，还能保留记忆、群聊和定时任务。这里的旧连接可以移除。">{legacy.map(row)}</SettingsGroup>}
    <SettingsGroup title="高级">
      <SettingsDetails title="手动添加连接" detail="旧版直连链接或手动填写地址">
        <div className="settings-actions" style={{ marginBottom: 8 }}>
          <button type="button" disabled={busy || keyStorage !== "available"} onClick={() => void paste()}>粘贴直连链接</button>
        </div>
        <AddConnection keyStorage={keyStorage} busy={busy} onAdded={async (name) => { setFeedback({ tone: "ok", text: `已添加“${name}”。` }); await onChanged() }} />
      </SettingsDetails>
    </SettingsGroup>
  </>
}

function ImportedAgentRow({ agent, busy: blocked, onOpenBot, onChanged, onAgentsChanged, onProblem }: { agent: AgentView; busy: boolean; onOpenBot?: ((id: string, ref?: string) => void) | undefined; onChanged(): Promise<void>; onAgentsChanged?: (() => void) | undefined; onProblem(message: string | null): void }) {
  const [asking, setAsking] = useState(false)
  const [working, setWorking] = useState(false)
  const busy = blocked || working
  const remove = async (): Promise<void> => {
    setWorking(true); onProblem(null)
    const result = await window.flybots.deleteAgent("voxloom", agent.ref)
    setWorking(false); setAsking(false)
    if (!result.ok) { onProblem(result.error.message); return }
    await onChanged()
    onAgentsChanged?.()
  }
  return <SettingsRow title={<span className="settings-avatar"><AgentAvatar icon={builtinAgentIcon(agent.icon, agent.ref)} />{agent.name}</span>}
    detail={agent.callable ? undefined : agent.callableReason ?? "暂时不能用，请检查授权。"}
    control={<div className="settings-actions">
      {!asking && onOpenBot && <button type="button" disabled={!agent.callable || busy} onClick={() => onOpenBot("voxloom", agent.ref)}>打开会话</button>}
      <RemoveButton label="移除" confirm="确认移除" asking={asking} busy={busy} onAsk={setAsking} onRemove={() => void remove()} />
    </div>} />
}

function ConnectionRow({ bot, onChanged, onProblem, onOpen }: { bot: BotView; onChanged(): Promise<void>; onProblem(message: string | null): void; onOpen?: (() => void) | undefined }) {
  const [open, setOpen] = useState(false)
  const [asking, setAsking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [test, setTest] = useState<BotTestResult | null>(null)
  const shown = test === null ? null : describeTest(test)
  const act = async (work: () => Promise<{ ok: true } | { ok: false; error: { message: string } }>): Promise<void> => {
    setBusy(true); onProblem(null)
    const result = await work()
    setBusy(false); setAsking(false)
    if (result.ok) await onChanged(); else onProblem(result.error.message)
  }
  const check = async (): Promise<void> => {
    setBusy(true); setTest(null)
    const result = await window.flybots.testBot({ botId: bot.id })
    setBusy(false)
    setTest(result.ok ? result.value : { ok: false, code: result.error.code, message: result.error.message })
  }
  return <div data-bot={bot.name}><SettingsRow title={<><span className="settings-avatar"><AgentAvatar icon={builtinAgentIcon(undefined, bot.id)} />{bot.name}</span><Pill tone={bot.problem === undefined ? undefined : "warn"}>{bot.problem !== undefined ? "需要检查" : bot.kind === "acp" ? "本机 CLI" : "直连"}</Pill></>}
    detail={bot.problem ?? bot.host} control={<>
      {onOpen && bot.kind === "a2a" && <button type="button" onClick={onOpen}>打开会话</button>}
      <button type="button" aria-expanded={open} aria-label={`管理 ${bot.name}`} onClick={() => { setOpen(!open); setAsking(false) }}>{open ? "收起" : "管理"}</button>
    </>}>
    {open && <div className="settings-fold-body">
      <div className="settings-lines">
        {describeCapabilities(bot) !== "" && <p>{describeCapabilities(bot)}</p>}
        {bot.kind === "a2a" && <p>{bot.hasKey ? "密钥已加密保存在这台电脑上。" : "没有密钥。"}</p>}
        {bot.collabGrant === true && <p role="status">所有 Qoder 连接都能直接和本机 Agent 通信，不再逐条确认。 <button type="button" disabled={busy} onClick={() => void act(() => window.flybots.revokeCollabGrant(bot.id))}>撤销授权</button></p>}
      </div>
      {shown !== null && <p className={`note${shown.tone === "bad" ? " warn" : ""}`} role="status">{shown.text}</p>}
      <div className="settings-foot">
        {asking ? <span className="muted">{bot.hasKey ? "密钥也会一起删除。" : "移除后可以重新添加。"}</span> : <button type="button" disabled={busy} onClick={() => void check()}>{busy ? "正在测试…" : "测试连接"}</button>}
        {bot.removable && <div className="settings-actions"><RemoveButton label="移除" confirm="确认移除" asking={asking} busy={busy} onAsk={setAsking} onRemove={() => void act(() => window.flybots.removeBot(bot.id))} /></div>}
      </div>
    </div>}
  </SettingsRow></div>
}

/** Lives inside a fold: closing it drops the key that was typed. */
function AddConnection({ keyStorage, busy: blocked, onAdded }: { keyStorage: Props["keyStorage"]; busy: boolean; onAdded(name: string): Promise<void> }) {
  const [form, setForm] = useState({ name: "", agentUrl: "", key: "" })
  const [showKey, setShowKey] = useState(false)
  const [working, setWorking] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [test, setTest] = useState<BotTestResult | null>(null)
  const keyId = useId()
  const busy = blocked || working, noKeys = keyStorage !== "available"
  const key = form.key.trim() === "" || noKeys ? {} : { key: form.key }

  const add = async (): Promise<void> => {
    const checked = checkBotForm(form)
    if (!checked.ok) { setProblem(checked.message); return }
    setWorking(true); setProblem(null)
    const result = await window.flybots.addBot({ name: checked.name, agentUrl: checked.agentUrl, ...key })
    setWorking(false); setShowKey(false)
    setForm((current) => result.ok ? { name: "", agentUrl: "", key: "" } : { ...current, key: "" })
    if (!result.ok) { setProblem(result.error.message); return }
    setTest(null)
    await onAdded(checked.name)
  }
  const check = async (): Promise<void> => {
    const checked = checkBotForm({ name: form.name || "x", agentUrl: form.agentUrl })
    if (!checked.ok) { setProblem(checked.message); return }
    setWorking(true); setProblem(null); setTest(null)
    const result = await window.flybots.testBot({ agentUrl: checked.agentUrl, ...key })
    setWorking(false)
    if (result.ok) setTest(result.value); else setProblem(result.error.message)
  }
  return (
    <form className="settings-form" aria-label="手动添加连接" onSubmit={(event) => { event.preventDefault(); void add() }}>
      <label className="field"><span>名称</span><input type="text" value={form.name} maxLength={80} autoComplete="off" onChange={(event) => setForm({ ...form, name: event.target.value })} /></label>
      <label className="field"><span>Agent 地址</span><input type="text" value={form.agentUrl} placeholder="https://host/a2a/agents/ID" autoComplete="off" spellCheck={false} onChange={(event) => setForm({ ...form, agentUrl: event.target.value })} /></label>
      <div className="field"><label htmlFor={keyId}>密钥（可以不填）</label>
        <div className="settings-inline">
          <input id={keyId} type={showKey ? "text" : "password"} className={showKey ? "secret-text" : undefined} value={form.key} autoComplete="off" spellCheck={false} disabled={noKeys} onChange={(event) => setForm({ ...form, key: event.target.value })} />
          <button type="button" className="quiet" disabled={noKeys} aria-pressed={showKey} aria-label={showKey ? "隐藏密钥" : "显示密钥"} onClick={() => setShowKey(!showKey)}>{showKey ? "隐藏" : "显示"}</button>
        </div>
        <p className="settings-item-detail">{keyStorage === "unavailable" ? "系统的密钥存储不可用，现在只能添加不需要密钥的 Agent。" : "密钥由系统加密保存，只会发送到上面的地址。"}</p>
      </div>
      {problem !== null && <p className="note warn" role="alert">{problem}</p>}
      {test !== null && <p className={`note${test.ok ? "" : " warn"}`} role="status">{describeTest(test).text}</p>}
      <div className="settings-actions">
        <button type="button" disabled={busy} onClick={() => void check()}>测试连接</button>
        <button type="submit" className="primary" disabled={busy}>添加连接</button>
      </div>
    </form>
  )
}
