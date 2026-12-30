import { useId, useState, type FormEvent, type ReactNode } from "react"
import { DEFAULT_A2A_PORT, MAX_A2A_PORT, MIN_A2A_PORT } from "../../shared/network-settings.ts"
import type { A2aInboundModeView, A2aInboundPolicyOutcome, ProxyMode, SettingsView } from "../../shared/model.ts"
import type { SettingsPatch } from "../../shared/ipc.ts"
import { A2A_INBOUND_MODE_OPTIONS } from "../state/network-agents.ts"
import { checkLan, checkProxy, checkRelay, CUSTOM_HOST, lanForm, lanState, proxyForm, relayForm, relayState, same } from "../state/network-form.ts"
import { SaveLine, SettingsChoices, SettingsDetails, SettingsGroup, SettingsRow, SettingsSwitch } from "./SettingsKit.tsx"

interface FormProps { settings: SettingsView | null; busy: boolean; /** The problem in words, or null when it was saved. */ save(patch: SettingsPatch): Promise<string | null> }
interface Props extends FormProps {
  applyRelay?: ((patch: NonNullable<SettingsPatch["p2pRelay"]>) => Promise<string | null>) | undefined
  policy: A2aInboundPolicyOutcome | null
  policyBusy: boolean
  onDefaultMode(mode: A2aInboundModeView): void
  onOpenContacts?: (() => void) | undefined
}

/** 网络设置. Every form keeps only what was typed, so a new status read never overwrites it. */
export function NetworkSettings({ settings, busy, save, applyRelay, policy, policyBusy, onDefaultMode, onOpenContacts }: Props) {
  const form = { settings, busy, save }
  return <>
    <RelaySettings {...form} applyRelay={applyRelay} onOpenContacts={onOpenContacts} />
    {policy?.status !== "unsupported" && <SettingsGroup title="收到外部消息时" hint="没有单独设置过的 Agent 都这样处理，选了马上生效。">
      <SettingsChoices label="收到外部消息时" name="inbound-default" value={policy?.policy.defaultMode ?? "context"} disabled={busy || policyBusy || policy === null}
        options={A2A_INBOUND_MODE_OPTIONS.map((option) => ({ value: option.mode, label: option.label, detail: option.description }))} onChange={onDefaultMode} />
    </SettingsGroup>}
    <ProxyRows {...form} />
    <SettingsGroup title="高级">
      <SettingsDetails title="局域网共享（旧版直连）" detail="仅在需要兼容旧版 HTTPS 证书直连时开启"><LanSettings {...form} /></SettingsDetails>
    </SettingsGroup>
  </>
}

/** A draft over the saved values, checked and saved together. */
function useForm<T extends object, P>(saved: T, check: (form: T) => { ok: true; value: P } | { ok: false; message: string }, send: (value: P) => Promise<string | null>) {
  const [draft, setDraft] = useState<T | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const values = draft ?? saved
  return {
    values, problem,
    changed: draft !== null && !same(draft, saved),
    set: (patch: Partial<T>) => { setDraft({ ...values, ...patch }); setProblem(null) },
    discard: () => { setDraft(null); setProblem(null) },
    submit: (event: FormEvent) => {
      event.preventDefault()
      const checked = check(values)
      if (!checked.ok) { setProblem(checked.message); return }
      void send(checked.value).then((message) => { setProblem(message); if (message === null) setDraft(null) })
    },
  }
}

function Foot({ form, busy, saveLabel }: { form: { changed: boolean; problem: string | null; discard(): void }; busy: boolean; saveLabel?: string | undefined }) {
  return <>{form.problem !== null && <p className="settings-note note warn" role="alert">{form.problem}</p>}
    {form.changed && <SaveLine busy={busy} {...(saveLabel === undefined ? {} : { saveLabel })} onDiscard={form.discard} />}</>
}

function TextRow({ title, detail, value, placeholder, disabled, onChange }: { title: string; detail?: ReactNode; value: string; placeholder: string; disabled: boolean; onChange(value: string): void }) {
  const id = useId()
  return <SettingsRow title={<label htmlFor={id}>{title}</label>} detail={detail} control={
    <input id={id} type="text" className="settings-text-input" value={value} placeholder={placeholder} disabled={disabled} autoComplete="off" spellCheck={false} onChange={(event) => onChange(event.target.value)} />} />
}

function LanSettings({ settings, busy, save }: FormProps) {
  const form = useForm(lanForm(settings?.a2aSharing), checkLan, (a2aSharing) => save({ a2aSharing }))
  const { values, set } = form
  const off = busy || settings === null
  const interfaces = settings?.a2aSharing.interfaces ?? []
  return (
    <form aria-label="局域网共享" noValidate onSubmit={form.submit}>
      <SettingsGroup title="局域网共享">
        <SettingsSwitch title="开启局域网共享" detail={<span role="status">{settings === null ? "正在读取…" : lanState(settings.a2aSharing).text}</span>} checked={values.enabled} disabled={off} onChange={(enabled) => set({ enabled })} />
        {values.enabled && <>
          <SettingsRow title="监听地址" detail={values.host === "" ? "电脑的地址变了也能跟上，二维码会自动更新。" : "固定地址后不再自动发现，地址变了要重新分享。"} control={
            <select aria-label="监听地址" value={values.host} disabled={off} onChange={(event) => set({ host: event.target.value })}>
              <option value="">自动选择</option>
              {values.host !== "" && values.host !== CUSTOM_HOST && !interfaces.some((item) => item.address === values.host) && <option value={values.host}>{values.host}（现在没有连接）</option>}
              {interfaces.map((item) => <option key={item.address} value={item.address}>{item.address}（{item.name}）</option>)}
              <option value={CUSTOM_HOST}>自己填写…</option>
            </select>} />
          {values.host === CUSTOM_HOST && <TextRow title="自己填写的地址" value={values.custom} placeholder="10.0.0.12" disabled={off} onChange={(custom) => set({ custom })} />}
          <SettingsRow title="端口" control={<input type="number" className="settings-number-input" aria-label="端口" min={MIN_A2A_PORT} max={MAX_A2A_PORT} value={values.port} placeholder={String(DEFAULT_A2A_PORT)} disabled={off} onChange={(event) => set({ port: event.target.value })} />} />
        </>}
        <Foot form={form} busy={busy} />
      </SettingsGroup>
    </form>
  )
}

function RelaySettings({ settings, busy, save, applyRelay, onOpenContacts }: FormProps & Pick<Props, "applyRelay" | "onOpenContacts">) {
  const sendRelay = applyRelay ?? ((p2pRelay: NonNullable<SettingsPatch["p2pRelay"]>) => save({ p2pRelay }))
  const form = useForm(relayForm(settings?.p2pRelay), checkRelay, sendRelay)
  const { values, set } = form
  const off = busy || settings === null
  const [copiedCmd, setCopiedCmd] = useState(false)
  const relayCmd = "voxloom relay --port 47830"
  const resetLocal = (): void => {
    void sendRelay({ enabled: false, url: null, certPin: null }).then((message) => {
      if (message === null) form.discard()
    })
  }
  const copyCommand = (): void => {
    void navigator.clipboard?.writeText(relayCmd).then(() => {
      setCopiedCmd(true)
      window.setTimeout(() => setCopiedCmd(false), 2000)
    }).catch(() => undefined)
  }
  return (
    <form aria-label="中转服务器" noValidate onSubmit={form.submit}>
      <SettingsGroup title="中转服务器" hint={<>留空则自动使用本机中转；填写固定 IP 或域名（支持 http:// 和 https://）后，对方即使换了 IP 也不影响使用。Agent、{onOpenContacts === undefined ? "好友名片" : <button type="button" className="link" onClick={onOpenContacts}>好友名片</button>}和团队名片都统一走这里。</>}>
        <SettingsRow title="当前状态" detail={<span role="status">{settings === null ? "正在读取…" : relayState(settings.p2pRelay).text}</span>} control={values.url !== "" || settings?.p2pRelay?.mode === "external" ? <button type="button" className="quiet" disabled={off} onClick={resetLocal}>改回本机</button> : null} />
        <TextRow title="固定中转地址（可选）" detail="可直接填 192.168.1.10:47830 或 http://relay.example.com:47830，留空即本机。" value={values.url} placeholder="http://192.168.1.10:47830" disabled={off} onChange={(url) => set({ url, enabled: url.trim() !== "" })} />
        {values.url.trim().toLowerCase().startsWith("https://") && <TextRow title="证书指纹（可选）" detail="自签 HTTPS 证书时填写 SHA-256 指纹。" value={values.pin} placeholder="64 位十六进制字符" disabled={off} onChange={(pin) => set({ pin })} />}
        <SettingsDetails title="如何在固定机器上部署中转？" detail="只需一行命令，即使走 HTTP 也全程端到端加密">
          <div className="settings-inline">
            <code>{relayCmd}</code>
            <button type="button" className="quiet" onClick={copyCommand}>{copiedCmd ? "已复制" : "复制命令"}</button>
          </div>
          <p className="settings-item-detail">在固定 IP 或域名的机器上运行该命令后，把机器地址（例如 <code>192.168.1.10:47830</code>）填到上面并点「保存并生效」。所有消息均端到端加密，中转服务器看不到明文。</p>
        </SettingsDetails>
        <Foot form={form} busy={busy} saveLabel="保存并生效" />
      </SettingsGroup>
    </form>
  )
}

function ProxyRows({ settings, busy, save }: FormProps) {
  const form = useForm(proxyForm(settings?.proxy), checkProxy, (proxy) => save({ proxy }))
  const { values, set } = form
  const off = busy || settings === null
  return (
    <form aria-label="代理" noValidate onSubmit={form.submit}>
      <SettingsGroup title="代理">
        <SettingsRow title="访问外网时" detail="模型、技能市场等请求都走这里。" control={
          <select aria-label="代理方式" value={values.mode} disabled={off} onChange={(event) => set({ mode: event.target.value as ProxyMode })}>
            <option value="system">跟随系统设置</option><option value="direct">不用代理</option><option value="manual">自己填写</option>
          </select>} />
        {values.mode === "manual" && <>
          <TextRow title="HTTP 代理" value={values.http} placeholder="http://127.0.0.1:7890" disabled={off} onChange={(http) => set({ http })} />
          <TextRow title="HTTPS 代理" value={values.https} placeholder="http://127.0.0.1:7890" disabled={off} onChange={(https) => set({ https })} />
          <TextRow title="不走代理的地址" detail="用逗号隔开。" value={values.bypass} placeholder="localhost,127.0.0.1" disabled={off} onChange={(bypass) => set({ bypass })} />
        </>}
        <Foot form={form} busy={busy} />
      </SettingsGroup>
    </form>
  )
}
