import { useId, useState, type ReactNode } from "react"
import { THIS_COMPUTER } from "../../shared/groups.ts"
import { Icon } from "../../shared/Icon.tsx"
import type { BotView } from "../../shared/model.ts"

/**
 * The one shape of every settings page: a title, then groups from top to bottom; a group is a list of rows; a row has its
 * name and explanation on the left and one control on the right. What takes more room opens under its own row.
 */
export function SettingsFrame({ title, intro, action, wide = false, children }: { title: string; /** Room for a table. */ wide?: boolean; intro?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <div className={`settings-page${wide ? " is-wide" : ""}`}>
      <header className="settings-head">
        <h1>{title}</h1>
        {action !== undefined && <div className="settings-actions">{action}</div>}
        {intro !== undefined && <p className="muted">{intro}</p>}
      </header>
      {children}
    </div>
  )
}

/** Which engine a page is about; nothing to choose with only one. */
export function EnginePicker({ engines, value, onPick }: { engines: readonly BotView[]; value: string; onPick(id: string): void }) {
  if (engines.length < 2) return null
  return <select aria-label="哪台电脑" value={value} onChange={(event) => onPick(event.target.value)}>
    {engines.map((engine) => <option key={engine.id} value={engine.id}>{engine.id === "voxloom" ? THIS_COMPUTER : engine.name}</option>)}
  </select>
}

export function SettingsGroup({ title, label = title, hint, action, children }: { title?: string; /** The accessible name when the title is not shown. */ label?: string | undefined; hint?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="settings-group" aria-label={label}>
      {(title !== undefined || action !== undefined) && <div className="settings-group-head">{title !== undefined && <h2>{title}</h2>}{action}</div>}
      {hint !== undefined && <p className="settings-hint">{hint}</p>}
      <div className="settings-rows">{children}</div>
    </section>
  )
}

export function SettingsRow({ title, detail, control, children }: { title: ReactNode; detail?: ReactNode; control?: ReactNode; children?: ReactNode }) {
  return (
    <div className="settings-item">
      <div className="settings-item-line">
        <div className="settings-item-text"><div className="settings-item-title">{title}</div>{detail !== undefined && detail !== "" && <div className="settings-item-detail">{detail}</div>}</div>
        {control !== undefined && <div className="settings-actions">{control}</div>}
      </div>
      {children}
    </div>
  )
}

/** A row whose control is a switch; the whole line toggles it. */
export function SettingsSwitch({ title, detail, checked, disabled = false, onChange, children }: { title: string; detail?: ReactNode; checked: boolean; disabled?: boolean; onChange(checked: boolean): void; children?: ReactNode }) {
  const id = useId()
  return (
    <div className="settings-item">
      <label className="settings-toggle settings-item-line">
        <span className="settings-item-text"><span className="settings-item-title">{title}</span>{detail !== undefined && <span className="settings-item-detail" id={id}>{detail}</span>}</span>
        <input type="checkbox" aria-label={title} aria-describedby={detail === undefined ? undefined : id} checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      </label>
      {children}
    </div>
  )
}

/** A row that opens: what belongs to one thing is edited under that thing. */
export function SettingsFold({ title, detail, open, onToggle, children }: { title: ReactNode; detail?: ReactNode; open: boolean; onToggle(): void; children: ReactNode }) {
  const id = useId()
  return (
    <div className={`settings-item settings-fold${open ? " is-open" : ""}`}>
      <button type="button" className="settings-item-line" aria-expanded={open} aria-controls={open ? id : undefined} onClick={onToggle}>
        <span className="settings-item-text"><span className="settings-item-title">{title}</span>{detail !== undefined && detail !== "" && <span className="settings-item-detail">{detail}</span>}</span>
        <Icon name="chevron-down" size={16} />
      </button>
      {open && <div className="settings-fold-body" id={id}>{children}</div>}
    </div>
  )
}

/** A fold that keeps its own state. What is typed inside is dropped when it closes. */
export function SettingsDetails({ title, detail, initiallyOpen = false, children }: { title: ReactNode; detail?: ReactNode; initiallyOpen?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(initiallyOpen)
  return <SettingsFold title={title} detail={detail} open={open} onToggle={() => setOpen(!open)}>{children}</SettingsFold>
}

/** One of several, from top to bottom, each with a line on what it does. */
export function SettingsChoices<T extends string>({ label, name, value, options, disabled = false, onChange }: { label: string; name: string; value: T; options: ReadonlyArray<{ value: T; label: string; detail?: string }>; disabled?: boolean; onChange(value: T): void }) {
  return (
    <div role="radiogroup" aria-label={label} className="settings-choices">
      {options.map((option) => <label key={option.value} className="settings-choice">
        <input type="radio" name={name} aria-label={option.label} checked={value === option.value} disabled={disabled} onChange={() => onChange(option.value)} />
        <span className="settings-item-text">{option.label}{option.detail !== undefined && <span className="settings-item-detail">{option.detail}</span>}</span>
      </label>)}
    </div>
  )
}

/** Under a form with changes: what is waiting, drop it, keep it. A submit button, so Enter in a field saves too. */
export function SaveLine({ busy, blocked = false, note = "有改动还没保存", saveLabel = "保存", onDiscard }: { busy: boolean; blocked?: boolean; note?: string; saveLabel?: string; onDiscard(): void }) {
  return <div className="settings-item"><div className="settings-item-line">
    <span className="settings-item-text muted">{note}</span>
    <div className="settings-actions"><button type="button" disabled={busy} onClick={onDiscard}>放弃更改</button><button type="submit" className="primary" disabled={busy || blocked}>{saveLabel}</button></div>
  </div></div>
}

export function Pill({ children, tone }: { children: ReactNode; tone?: "accent" | "warn" | undefined }) {
  return <span className={`pill${tone === undefined ? "" : ` is-${tone}`}`}>{children}</span>
}

/** A few choices of which one is on; the rest of the form follows it. */
export function Segments<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: ReadonlyArray<{ value: T; label: string; disabled?: boolean; title?: string }>; onChange(value: T): void }) {
  return (
    <div className="segments" role="group" aria-label={label}>
      {options.map((option) => <button key={option.value} type="button" aria-pressed={value === option.value} disabled={option.disabled} title={option.title} onClick={() => onChange(option.value)}>{option.label}</button>)}
    </div>
  )
}

/** Delete, asked once more in place. */
export function RemoveButton({ label, confirm, asking, busy, onAsk, onRemove }: { label: string; confirm: string; asking: boolean; busy: boolean; onAsk(asking: boolean): void; onRemove(): void }) {
  return asking
    ? <><button type="button" className="danger" disabled={busy} onClick={onRemove}>{confirm}</button><button type="button" disabled={busy} onClick={() => onAsk(false)}>取消</button></>
    : <button type="button" className="danger-quiet" disabled={busy} onClick={() => onAsk(true)}>{label}</button>
}

export interface Feedback { tone: "ok" | "warn"; text: string }
export function FeedbackLine({ feedback }: { feedback: Feedback | null }) {
  return feedback === null ? null : <p className={`settings-banner ${feedback.tone}`} role={feedback.tone === "warn" ? "alert" : "status"}>{feedback.text}</p>
}
