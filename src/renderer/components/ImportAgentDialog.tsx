import { useEffect, useRef, useState } from "react"
import { Icon } from "../../shared/Icon.tsx"
import { engineWords } from "../../shared/engine-words.ts"
import type { A2aImportConfirmOutcome, A2aImportPreviewView, A2aImportSourcePayload, BotView } from "../../shared/model.ts"
import { Modal } from "./BundleDialogs.tsx"
import { QcaSetupForm } from "./QcaSetup.tsx"

interface Props {
  open: boolean
  bot: BotView | null
  onClose(): void
  onOpenContacts?: (() => void) | undefined
  onChooseLocalBundle(botId: string): void
  onRemoteImported(outcome: A2aImportConfirmOutcome, botId: string): void
  onPmImported?(contactId: string): void
}

const tabs = [
  { id: "remote", title: "远程 A2A", icon: "network" },
  { id: "qca", title: "Qoder 云端", icon: "cloud" },
  { id: "local", title: "本地副本", icon: "monitor" },
] as const

type Step =
  | { type: "choose" | "loading" | "importing" }
  | { type: "preview"; preview: A2aImportPreviewView }
  | { type: "done" | "failed"; message: string }

export function ImportAgentDialog(props: Props) {
  return props.open && props.bot ? <OpenImport key={props.bot.id} {...props} bot={props.bot} /> : null
}

function OpenImport({ bot, onClose, onChooseLocalBundle, onRemoteImported, onOpenContacts, onPmImported }: Props & { bot: BotView }) {
  const [tab, setTab] = useState<typeof tabs[number]["id"]>("remote")
  const [qcaBusy, setQcaBusy] = useState(false)
  const [step, setStep] = useState<Step>({ type: "choose" })
  const [manualOpen, setManualOpen] = useState(false)
  const [pastedCard, setPastedCard] = useState("")
  const [cardUrl, setCardUrl] = useState("")
  const [urlAllowPrivate, setUrlAllowPrivate] = useState(false)
  const [urlRequiresKey, setUrlRequiresKey] = useState(false)
  const [alias, setAlias] = useState("")
  const [allowPrivateConfirmed, setAllowPrivateConfirmed] = useState(false)
  const preview = step.type === "preview" ? step.preview : null
  const busy = qcaBusy || step.type === "loading" || step.type === "importing"
  const supportsBundles = bot.capabilities?.bundles === true

  // Even a late response for a closed dialog can own a one-time credential in main.
  const current = useRef(0)
  const handle = useRef<string | null>(null)
  const release = (): void => {
    current.current++
    if (handle.current !== null) void window.flybots.cancelA2aImport(handle.current)
    handle.current = null
  }
  useEffect(() => release, [])
  const close = (): void => { release(); onClose() }
  const back = (): void => { release(); setStep({ type: "choose" }) }

  const runPreview = async (source: A2aImportSourcePayload): Promise<void> => {
    if (busy) return
    const request = ++current.current
    setStep({ type: "loading" })
    const r = await window.flybots.previewA2aImport(source)
    if (request !== current.current) {
      if (r.ok && r.value.status === "preview") void window.flybots.cancelA2aImport(r.value.preview.handle)
      return
    }
    if (!r.ok) { setStep({ type: "failed", message: engineWords(r.error.message) }); return }
    if (r.value.status === "cancelled") { back(); return }
    if (r.value.status === "pm_imported") { onPmImported?.(r.value.contactId); close(); return }
    const next = r.value.preview
    handle.current = next.handle
    setAlias(next.name)
    setAllowPrivateConfirmed(source.mode === "url" && source.allowPrivate)
    setStep({ type: "preview", preview: next })
  }

  const confirm = async (): Promise<void> => {
    if (!preview || !alias.trim() || (preview.isPrivateAddress && !allowPrivateConfirmed)) return
    setStep({ type: "importing" })
    handle.current = null // confirmation consumes the handle
    const r = await window.flybots.confirmA2aImport({
      handle: preview.handle, name: alias.trim(), allowPrivate: preview.isPrivateAddress && allowPrivateConfirmed,
    })
    if (!r.ok) {
      void window.flybots.cancelA2aImport(preview.handle)
      setStep({ type: "failed", message: engineWords(r.error.message) })
      return
    }
    onRemoteImported(r.value, bot.id)
    const outcome = r.value
    if (outcome.status === "busy") setStep({ type: "failed", message: engineWords(outcome.message) })
    else if (outcome.status === "awaiting_key") setStep({ type: "done", message: "请在独立的安全窗口中输入访问密钥，完成连接。" })
    else setStep({ type: "done", message: `已连接「${outcome.status === "imported_agent" ? outcome.name : outcome.bot.name}」。` })
  }

  const contacts = onOpenContacts
    ? <button type="button" className="transfer-link" onClick={() => { close(); onOpenContacts() }}>
        <Icon name="users" size={16} />跨网访问，前往联系人配对
      </button>
    : <span className="muted">跨网访问请在联系人中配对，并请对方授权。</span>

  return (
    <Modal title={preview ? "确认远程助手" : "导入助手"} busy={busy} onClose={close}>
      <div className="transfer-pane transfer-import">
        {step.type === "choose" && <>
          <div className="transfer-tabs" role="tablist" aria-label="导入方式" onKeyDown={event => {
            const at = tabs.findIndex(item => item.id === tab)
            const next = event.key === "ArrowRight" ? (at + 1) % tabs.length
              : event.key === "ArrowLeft" ? (at + tabs.length - 1) % tabs.length
              : event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : -1
            if (next < 0 || qcaBusy) return
            event.preventDefault()
            const button = event.currentTarget.querySelectorAll<HTMLButtonElement>("button")[next]
            button?.focus()
            button?.click()
          }}>
            {tabs.map(item => (
              <button key={item.id} id={`transfer-tab-${item.id}`} type="button" role="tab" disabled={qcaBusy}
                aria-label={item.id === "local" ? "本地副本 · Local .vxagent copy" : undefined}
                aria-selected={tab === item.id} tabIndex={tab === item.id ? 0 : -1}
                aria-controls="transfer-panel" onClick={() => setTab(item.id)}>
                <Icon name={item.icon} size={16} />{item.title}
              </button>
            ))}
          </div>
          <div id="transfer-panel" className="transfer-section" role="tabpanel" aria-labelledby={`transfer-tab-${tab}`}>
            {tab === "qca" && <QcaSetupForm onClose={close} busy={qcaBusy} setBusy={setQcaBusy}
              onConnected={connected => { onRemoteImported({ status: "imported_bot", bot: connected }, bot.id); close() }} />}
            {tab === "local" && <>
              <p>从 .vxagent 文件导入副本，在{bot.server ? `「${bot.name}」` : "本机"}运行，使用自己的模型、技能和工具。</p>
              {!supportsBundles && <p className="transfer-caution" role="alert">当前 VoxLoom 不支持 .vxagent 文件。请升级后再试。</p>}
              <div className="transfer-footer">
                <button type="button" onClick={close}>取消</button>
                {supportsBundles && <button type="button" className="primary" aria-label="选择 .vxagent 文件… · Choose .vxagent file…"
                  onClick={() => { close(); onChooseLocalBundle(bot.id) }}>选择 .vxagent 文件…</button>}
              </div>
            </>}
            {tab === "remote" && <>
              <p>粘贴对方的 Agent 名片（<code>vxa1_…</code>），导入后立即可用，无需对方再次同意。</p>
              <div className="transfer-fields">
                <textarea rows={3} aria-label="Agent 名片" value={pastedCard} placeholder="粘贴 vxa1_… 名片" autoComplete="off" spellCheck={false}
                  onChange={e => setPastedCard(e.target.value)} />
                <div className="transfer-sources">
                  <button type="button" className="primary transfer-action" disabled={!pastedCard.trim()} onClick={() => { void runPreview({ botId: bot.id, mode: "text", text: pastedCard.trim() }) }}>
                    读取并导入
                  </button>
                  <button type="button" className="transfer-action" onClick={() => { void runPreview({ botId: bot.id, mode: "clipboard" }) }}>
                    <Icon name="copy" size={17} />从剪贴板读取
                  </button>
                </div>
              </div>
              <details className="transfer-details" open={manualOpen} onToggle={event => setManualOpen(event.currentTarget.open)}>
                <summary>更多导入方式（旧版文件 / 手动地址）</summary>
                <div className="transfer-fields">
                  <button type="button" className="transfer-action" onClick={() => { void runPreview({ botId: bot.id, mode: "file" }) }}>
                    <Icon name="file" size={17} />打开 .a2a.json 文件…
                  </button>
                </div>
                <form className="transfer-fields" onSubmit={event => {
                  event.preventDefault()
                  if (cardUrl.trim()) void runPreview({ botId: bot.id, mode: "url", cardUrl: cardUrl.trim(), allowPrivate: urlAllowPrivate, requiresKey: urlRequiresKey })
                }}>
                  <label>A2A 助手地址
                    <input type="text" value={cardUrl} placeholder="https://host/a2a/agents/ID" autoComplete="off" spellCheck={false}
                      onChange={e => { setCardUrl(e.target.value); setUrlAllowPrivate(false) }} />
                  </label>
                  <p className="muted">只填写地址。请勿在此输入密钥或粘贴完整的分享连接。</p>
                  <label className="transfer-check">
                    <input type="checkbox" checked={urlAllowPrivate} onChange={e => setUrlAllowPrivate(e.target.checked)} />
                    允许访问此内网或局域网地址
                  </label>
                  <label className="transfer-check">
                    <input type="checkbox" checked={urlRequiresKey} onChange={e => setUrlRequiresKey(e.target.checked)} />
                    需要访问密钥，稍后在独立的安全窗口中输入
                  </label>
                  <button type="submit" disabled={!cardUrl.trim()}>预览助手</button>
                </form>
              </details>
              <div className="transfer-footer"><button type="button" onClick={close}>取消</button></div>
            </>}
          </div>
        </>}

        {step.type === "loading" && <>
          <p role="status">正在读取连接并核验远程助手…</p>
          <div className="transfer-footer"><button type="button" onClick={close}>取消</button></div>
        </>}

        {preview && <>
          <div className="transfer-fields">
            {(preview.isPrivateAddress || preview.pinned) && (
              <p>{preview.roaming ? "已识别局域网设备，IP 变更后会自动查找。" : <>助手在 <strong>{preview.host}</strong> 上运行。</>}
                {preview.backendMode === "first_class" ? `将添加到「${bot.name}」。` : "将作为独立助手添加到 Flybots。"}</p>
            )}
            {preview.description !== "" && <p className="muted">{preview.description}</p>}
            <label>在 Flybots 中显示的名称
              <input type="text" value={alias} autoFocus maxLength={80} onChange={e => setAlias(e.target.value)} />
            </label>
          </div>
          {preview.directOnly && <p className="transfer-caution" role="status">Flybots 已验证直连，但 VoxLoom 未能核验助手名片。此助手暂时无法加入群聊。如需加入群聊，请检查局域网发现设置后重新导入。</p>}
          {(preview.isPrivateAddress || preview.pinned || preview.requiresSecureKey) && (
            <div className="transfer-verification">
              <p>{preview.pinned ? <>请与分享者核对证书指纹 <code>{preview.pinFingerprint}</code></> : "使用标准 HTTPS 验证，请确认地址属于分享者。"}</p>
              <p className="muted">{preview.keyVerified ? "访问密钥已验证。" : preview.hasKey ? "连接中已附带密钥。" : preview.requiresSecureKey ? "请在下一步的安全窗口中输入访问密钥。" : "连接未附带访问密钥。"}</p>
              {preview.isPrivateAddress && (
                <label className="transfer-check">
                  <input type="checkbox" checked={allowPrivateConfirmed} onChange={e => setAllowPrivateConfirmed(e.target.checked)} />
                  {preview.roaming ? "允许在局域网中重新连接这台已验证的设备" : "我确认允许访问此内网或局域网地址"}
                </label>
              )}
            </div>
          )}
          <details className="transfer-details">
            <summary>连接详情与技能（{preview.skills.length}）</summary>
            <div className="transfer-fields">
              <p>{preview.streaming ? "支持流式回复" : "整条消息回复"} · {preview.auth === "bearer" ? "Bearer 认证" : "无需身份认证"}</p>
              {preview.skills.length > 0 && <ul>{preview.skills.map(skill =>
                <li key={skill.id}><strong>{skill.name}</strong>{skill.description !== "" ? ` — ${skill.description}` : ""}</li>)}</ul>}
            </div>
          </details>
          <div className="transfer-footer">
            <button type="button" className="transfer-link" onClick={back}><Icon name="arrow-left" size={15} />返回</button>
            <button type="button" onClick={close}>取消</button>
            <button type="button" className="primary" disabled={!alias.trim() || (preview.isPrivateAddress && !allowPrivateConfirmed)}
              onClick={() => { void confirm() }}>{preview.requiresSecureKey ? "继续授权" : "确认导入"}</button>
          </div>
        </>}

        {step.type === "importing" && <p role="status">正在导入远程助手…</p>}
        {step.type === "done" && <>
          <p role="status">{step.message}</p>
          <div className="transfer-footer"><button type="button" className="primary" onClick={close}>关闭</button></div>
        </>}
        {step.type === "failed" && <>
          <p className="transfer-caution" role="alert">{step.message}</p>
          <div className="transfer-footer">
            {contacts}
            <button type="button" onClick={close}>关闭</button>
            <button type="button" className="primary" onClick={back}>重新选择</button>
          </div>
        </>}
      </div>
    </Modal>
  )
}
