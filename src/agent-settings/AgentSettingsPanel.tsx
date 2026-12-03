import type { ReactNode } from "react"

export interface SettingsCommand {
  label: string
  run(): void
  disabled?: boolean
}

export interface SettingsChoice {
  value: string
  label: string
  disabled?: boolean
}

export interface SettingsSelect {
  value: string
  options: readonly SettingsChoice[]
  note?: string | undefined
  busy?: boolean
  error?: string | null | undefined
  onPick(value: string): void
}

export interface SettingsItem {
  id: string
  name: string
  detail?: string | undefined
  status?: string | undefined
  error?: string | null | undefined
  actions?: readonly SettingsCommand[]
  editor?: ReactNode
}

export interface SettingsSection {
  state: "reported" | "unreported" | "failed" | "loading"
  items: readonly SettingsItem[]
  summary?: string | undefined
  reason?: string | undefined
  unavailable?: string | undefined
  note?: string | undefined
  footer?: ReactNode
  actions?: readonly SettingsCommand[]
}

export function AgentSettingsPanel({ name, backend, model, effort, modelNote, skills, mcp, webFetch, connections, busy, message, progress, children, showTitle = true, compact = false }: {
  name: string
  backend: "VoxLoom" | "Qoder Cloud Agents"
  model?: SettingsSelect | undefined
  effort?: SettingsSelect | undefined
  modelNote?: string | undefined
  skills: SettingsSection
  mcp: SettingsSection
  webFetch: SettingsSection
  connections: SettingsSection
  busy?: boolean
  message?: string | null
  progress?: string | undefined
  children?: ReactNode
  showTitle?: boolean
  compact?: boolean
}) {
  const modelNotes = [model?.note, effort?.note, modelNote].filter((note): note is string => Boolean(note))
  return (
    <section className={compact ? "agent-settings agent-settings-compact" : "agent-settings"} aria-label={`${name} agent settings`} aria-busy={busy || undefined}>
      {!compact && <div className="agent-settings-title">
        {showTitle && <h3>{name} settings</h3>}
        <p>{backend}</p>
      </div>}
      {progress && <p role="status">{progress}</p>}
      {message && <p className="agent-settings-error" role="alert">{message}</p>}
      {(!compact || model || effort || modelNote || children) && <section className="agent-settings-section">
        {!compact && <h4>Model and thinking</h4>}
        {model !== undefined && <AgentSettingSelect label="Model" field={model} showNote={!compact} />}
        {effort !== undefined && <AgentSettingSelect label="Thinking effort" field={effort} showNote={!compact} />}
        {!compact && modelNote !== undefined && <p>{modelNote}</p>}
        {children}
        {compact && modelNotes.length > 0 && <details className="agent-settings-disclosure">
          <summary><span>{model ? "Model details" : "Model availability"}</span></summary>
          <div className="agent-settings-disclosure-body">{modelNotes.map(note => <p key={note}>{note}</p>)}</div>
        </details>}
      </section>}
      <SettingsResources title="Skills" empty="No skills listed." section={skills} busy={busy} compact={compact} />
      <SettingsResources title="MCP servers" empty="No MCP servers configured." section={mcp} busy={busy} compact={compact} />
      <SettingsResources title="WebFetch" empty="No WebFetch configuration reported." section={webFetch} busy={busy} compact={compact} />
      <SettingsResources title="Connections" empty="No connections configured." section={connections} busy={busy} compact={compact} />
    </section>
  )
}

export function AgentSettingSelect({ label, field, showNote = true }: { label: string; field: SettingsSelect; showNote?: boolean }) {
  return <>
    <label className="agent-settings-field">
      <span>{label}</span>
      <select value={field.value} onChange={event => field.onPick(event.target.value)} disabled={field.busy || field.options.filter(option => !option.disabled).length < 1}
        aria-description={field.note}>
        {field.options.map(option => <option key={option.value} value={option.value} disabled={option.disabled}>{option.label}</option>)}
      </select>
    </label>
    {showNote && field.note && <p>{field.note}</p>}
    {field.error && <p className="agent-settings-error" role="alert">{field.error}</p>}
  </>
}

export function SettingsCommands({ commands, busy }: { commands?: readonly SettingsCommand[] | undefined; busy?: boolean | undefined }) {
  if (commands === undefined || commands.length === 0) return null
  return <div className="agent-settings-actions">
    {commands.map(command => <button key={command.label} type="button" disabled={busy || command.disabled} onClick={command.run}>{command.label}</button>)}
  </div>
}

export function SettingsResources({ title, empty, section, busy, compact = false }: { title: string; empty: string; section: SettingsSection; busy?: boolean | undefined; compact?: boolean }) {
  const content = <>
    {section.state === "loading" && <p role="status">Loading…</p>}
    {section.state === "unreported" && <p>{section.reason ?? "The backend did not report this setting."}</p>}
    {section.state === "failed" && <p className="agent-settings-error" role="alert">{section.reason ?? "Could not read this setting. Refresh and try again."}</p>}
    {section.state === "reported" && section.items.length === 0 && <p>{empty}</p>}
    {section.items.length > 0 && <ul className="agent-settings-items">
      {section.items.map(item => <li key={item.id}>
        <strong>{item.name}</strong>
        {item.status && <span>{item.status}</span>}
        {item.detail && <p>{item.detail}</p>}
        {item.error && <p className="agent-settings-error" role="alert">{item.error}</p>}
        {item.editor}
        <SettingsCommands commands={item.actions} busy={busy} />
      </li>)}
    </ul>}
    {section.note && <p>{section.note}</p>}
    {section.footer}
    {section.unavailable && section.unavailable !== section.reason && <p>{section.unavailable}</p>}
    <SettingsCommands commands={section.actions} busy={busy} />
  </>
  if (!compact) return <section className="agent-settings-section"><h4>{title}</h4>{content}</section>
  const readStatus = { loading: "Loading…", unreported: "Not reported", failed: "Could not load", reported: "" }[section.state]
  const summary = [section.summary, readStatus].filter(Boolean).join(" · ") || String(section.items.length)
  return <details className="agent-settings-disclosure">
    <summary><span>{title}</span><span className="agent-settings-summary">{summary}</span></summary>
    <div className="agent-settings-disclosure-body">{content}</div>
  </details>
}
