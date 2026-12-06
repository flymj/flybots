import { useId, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from "react"
import type { ScheduleDetailView, ScheduleTiming, ScheduleView } from "../../shared/model.ts"

export interface ScheduleTarget { botId: string; agentId: string; onChanged(): void }

type ScheduleRequest = Parameters<typeof window.flybots.schedule>[0]
type RoutineFields = { message: string; schedule: ScheduleTiming }

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

/** Whether this machine can read the zone at all. A machine without the zone's data cannot render or convert its wall-clock times. */
function zoneUsable(timezone: string): boolean {
  try { new Intl.DateTimeFormat("en", { timeZone: timezone }); return true } catch { return false }
}

/** The zones to offer: the one in use, this machine's own, then every zone it knows. A zone it does not know stays listed so it can be seen and replaced. */
function zoneOptions(current: string): string[] {
  const supported = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []
  return [...new Set([current, Intl.DateTimeFormat().resolvedOptions().timeZone, ...supported])].filter((zone) => zone !== "")
}

function localDateTime(value: string, timeZone?: string) {
  const date = new Date(value)
  return Number.isNaN(+date) ? value : new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium", timeStyle: "short", timeZone,
  }).format(date)
}

function clockTime(value: string) {
  const date = new Date(`2000-01-01T${value}Z`)
  return Number.isNaN(+date) ? value : new Intl.DateTimeFormat(undefined, { timeStyle: "short", timeZone: "UTC" }).format(date)
}

function timingLabel(schedule: ScheduleTiming) {
  switch (schedule.kind) {
    case "once": return `Once on ${localDateTime(schedule.at, schedule.timezone)}`
    case "interval": return `Every ${new Intl.NumberFormat().format(schedule.everySeconds / 60)} minutes${schedule.startAt ? `, starting ${localDateTime(schedule.startAt, schedule.timezone)}` : ""}`
    case "daily": return `Daily at ${clockTime(schedule.time)}`
    case "weekly": return `${schedule.daysOfWeek.map((day) => weekdays[day]).join(", ")} at ${clockTime(schedule.time)}`
  }
}

/** The instant as the wall clock of `timeZone`, for a `datetime-local` field. Empty when this machine cannot read the zone. */
function dateInput(value: string, timeZone: string) {
  if (!zoneUsable(timeZone)) return ""
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(value))
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.find(({ type }) => type === name)?.value
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}:${part("second")}`
}

// Electron's Chromium provides Temporal. Reject ambiguous or skipped wall-clock times at DST changes, and say which problem it is:
// a zone this machine cannot read is a different thing from a time the clocks make ambiguous.
function instantFor(value: string, timezone: string, original?: string) {
  if (!zoneUsable(timezone)) throw new Error(`This machine has no time zone called ${timezone}. Choose another time zone.`)
  if (original !== undefined && new Date(`${value}Z`).getTime() === new Date(`${dateInput(original, timezone)}Z`).getTime()) return original
  const { Temporal } = globalThis as typeof globalThis & {
    Temporal?: { ZonedDateTime: { from(value: string, options: { disambiguation: "reject" }): { toInstant(): { toString(): string } } } }
  }
  if (Temporal?.ZonedDateTime === undefined) throw new Error("This version of Flybots cannot convert local times. Update Flybots, then try again.")
  try {
    return Temporal.ZonedDateTime.from(`${value}[${timezone}]`, { disambiguation: "reject" }).toInstant().toString()
  } catch (cause) {
    if (!(cause instanceof RangeError)) throw cause
    throw new Error(`The clocks change in ${timezone} at that time, so it happens twice or not at all. Choose a date and time that occurs exactly once.`)
  }
}

function ScheduleForm({ detail, busy, stale = false, onSave, onCancel }: {
  detail?: ScheduleDetailView; busy: boolean; stale?: boolean; onSave(fields: RoutineFields): void; onCancel(): void
}) {
  const initial = detail?.schedule
  const [timezone, setTimezone] = useState(initial?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone)
  const zones = useMemo(() => zoneOptions(timezone), [timezone])
  const usable = zoneUsable(timezone)
  const [kind, setKind] = useState<ScheduleTiming["kind"]>(initial?.kind ?? "daily")
  const [validation, setValidation] = useState<string | null>(null)
  const messageId = useId()
  const timezoneId = useId()
  const validationRef = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => { if (validation !== null) validationRef.current?.focus() }, [validation])

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || stale) return
    const form = new FormData(event.currentTarget)
    const message = String(form.get("message") ?? "").trim()
    const time = String(form.get("time") ?? "")
    const date = String(form.get("date") ?? "")
    let schedule: ScheduleTiming
    try {
      if (message === "") throw new Error("Enter a message for this routine.")
      // Daily and weekly never convert a wall-clock time here, so the zone is checked before anything is built.
      if (!usable) throw new Error(`This machine has no time zone called ${timezone}. Choose another time zone.`)
      switch (kind) {
        case "once": {
          if (date === "") throw new Error("Choose a run date and time.")
          schedule = { kind, timezone, at: instantFor(date, timezone, initial?.kind === kind ? initial.at : undefined) }
          break
        }
        case "interval": {
          const everySeconds = Number(form.get("minutes")) * 60
          if (!Number.isFinite(everySeconds) || everySeconds < 900) throw new Error("Use an interval of at least 15 minutes.")
          if (!Number.isSafeInteger(Math.round(everySeconds)) || Math.abs(everySeconds - Math.round(everySeconds)) > 1e-6) {
            throw new Error("Choose an interval that resolves to a whole number of seconds.")
          }
          schedule = { kind, timezone, everySeconds: Math.round(everySeconds),
            ...(date === "" ? {} : { startAt: instantFor(date, timezone, initial?.kind === kind ? initial.startAt : undefined) }) }
          break
        }
        case "daily":
        case "weekly": {
          if (time === "") throw new Error("Choose a run time.")
          if (kind === "daily") schedule = { kind, timezone, time }
          else {
            const daysOfWeek = form.getAll("weekday").map(Number)
            if (daysOfWeek.length === 0) throw new Error("Choose at least one day of the week.")
            schedule = { kind, timezone, time, daysOfWeek }
          }
          break
        }
      }
    } catch (cause) {
      setValidation(cause instanceof Error ? cause.message : "Check the timing and try again.")
      return
    }
    setValidation(null)
    onSave({ message, schedule })
  }

  return <form className="inspector-card routine-form" aria-label={detail === undefined ? "Create routine" : "Edit routine"} onSubmit={submit} onInput={() => setValidation(null)} noValidate>
    <div className="routine-form-head">
      <strong>{detail === undefined ? "New routine" : "Edit routine"}</strong>
    </div>
    <div className="field">
      <label htmlFor={messageId}>Message</label>
      <textarea id={messageId} name="message" rows={3} defaultValue={detail?.message} required disabled={busy} />
    </div>
    <label className="field">Frequency<select name="kind" value={kind} disabled={busy} onChange={(event) => {
      setKind(event.currentTarget.value as ScheduleTiming["kind"])
      setValidation(null)
    }}>
      <option value="once">Once</option><option value="interval">At an interval</option>
      <option value="daily">Daily</option><option value="weekly">Weekly</option>
    </select></label>
    <label className="field" htmlFor={timezoneId}>Time zone
      <select id={timezoneId} name="timezone" value={timezone} disabled={busy} onChange={(event) => {
        setTimezone(event.currentTarget.value)
        setValidation(null)
      }}>
        {zones.map((zone) => <option key={zone} value={zone}>{zone}</option>)}
      </select>
    </label>
    {!usable && <p className="note warn" role="alert">This machine has no time zone called {timezone}, so its times cannot be shown or converted. Choose another time zone.</p>}
    {kind === "interval" && <label className="field">Repeat every (minutes)
      <input name="minutes" type="number" min={15} step="any" required defaultValue={initial?.kind === "interval" ? initial.everySeconds / 60 : 15} disabled={busy} />
    </label>}
    {(kind === "interval" || kind === "once") && <label className="field" key={kind}>
      {kind === "once" ? "Run at" : "Start at (optional)"}
      <input name="date" type="datetime-local" step={1} required={kind === "once"} disabled={busy}
        defaultValue={initial?.kind === "once" && kind === "once" ? dateInput(initial.at, timezone)
          : initial?.kind === "interval" && kind === "interval" && initial.startAt !== undefined ? dateInput(initial.startAt, timezone) : undefined} />
    </label>}
    {(kind === "daily" || kind === "weekly") && <label className="field">Run time
      <input name="time" type="time" required disabled={busy} defaultValue={initial?.kind === "daily" || initial?.kind === "weekly" ? initial.time : "09:00"} />
    </label>}
    {kind === "weekly" && <fieldset className="routine-weekdays" disabled={busy}>
      <legend>Days of the week</legend>
      {weekdays.map((day, index) => <label key={day}>
        <input type="checkbox" name="weekday" value={index} defaultChecked={initial?.kind === "weekly" && initial.daysOfWeek.includes(index)} /> {day}
      </label>)}
    </fieldset>}
    {validation !== null && <span className="note warn" role="alert" tabIndex={-1} ref={validationRef}>{validation}</span>}
    <div className="routine-actions">
      <button type="submit" className="primary" disabled={busy || stale}>Save routine</button>
      <button type="button" className="quiet" disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  </form>
}

export function SchedulesPanel({ target, schedules, listError }: { target: ScheduleTarget; schedules: ScheduleView[]; listError: string | null }) {
  const { botId, agentId } = target
  const [detail, setDetail] = useState<ScheduleDetailView | null>(null)
  const [busy, setBusy] = useState<ScheduleRequest["operation"] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [mode, setMode] = useState<"view" | "create" | "edit" | "delete">("view")
  const [latest, setLatest] = useState(() => new Map<string, ScheduleView | null>())
  const [conflicts, setConflicts] = useState(() => new Set<string>())
  const createAttempt = useRef<{ body: string; key: string } | null>(null)
  const pending = useRef(false)
  const visible = new Map(schedules.filter((row) => row.agentId === agentId).map((row) => [row.scheduleId, row]))
  for (const [id, row] of latest) {
    if (row === null) visible.delete(id)
    else if ((visible.get(id)?.revision ?? -1) < row.revision) visible.set(id, row)
  }
  const rows = [...visible.values()]
  const blocked = busy !== null || mode !== "view"
  const reviewed = detail === null || (!conflicts.has(detail.scheduleId) && (visible.get(detail.scheduleId)?.revision ?? detail.revision) <= detail.revision)

  async function request(operation: ScheduleRequest) {
    if (pending.current) return
    pending.current = true
    setBusy(operation.operation)
    setError(null)
    try {
      const result = await window.flybots.schedule(operation)
      const { operation: kind } = operation
      if (!result.ok) {
        if (kind !== "get" && kind !== "create" && (result.error.code === "revision_conflict" || result.error.code === "stale")) {
          setConflicts((previous) => new Set(previous).add(operation.scheduleId))
          setMode("view")
          setError(`${result.error.message} Open the routine again to review the latest version.`)
        } else setError(result.error.message)
        return
      }
      const value = result.value
      if (kind !== "create") {
        setConflicts((previous) => {
          const next = new Set(previous)
          next.delete(operation.scheduleId)
          return next
        })
      }
      if (value !== null) setLatest((previous) => new Map(previous).set(value.scheduleId, value))
      else if (kind === "delete" || kind === "get") {
        setLatest((previous) => new Map(previous).set(operation.scheduleId, null))
      }
      setDetail((current) => {
        if (kind === "set_enabled" || kind === "delete") {
          return current?.scheduleId === operation.scheduleId ? value : current
        }
        return value
      })
      if (kind === "get" && value === null) setError("This routine is no longer available.")
      if (kind !== "get") {
        setMode("view")
        target.onChanged()
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not complete the routine request. Try again.")
    } finally {
      pending.current = false
      setBusy(null)
    }
  }

  function create(fields: RoutineFields) {
    const body = JSON.stringify(fields)
    if (createAttempt.current?.body !== body) createAttempt.current = { body, key: crypto.randomUUID() }
    void request({ botId, agentId, operation: "create", ...fields, idempotencyKey: createAttempt.current.key })
  }

  function rowLabel(row: ScheduleView): string {
    return row.title || row.summary || row.scheduleId
  }

  function rowSubtitle(row: ScheduleView): string {
    if (!row.enabled) return "Paused"
    if (row.title && row.summary && row.title !== row.summary) return row.summary
    if (row.nextRunAt !== null) return localDateTime(row.nextRunAt)
    return "Active"
  }

  return <div className="routines-panel" aria-busy={busy !== null}>
    <section className="sidebar-section">
      <button type="button" className="sidebar-action-card" disabled={blocked} onClick={() => {
        setDetail(null)
        setError(null)
        createAttempt.current = null
        setMode("create")
      }}>
        <span className="sidebar-action-icon" aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
            <rect x="2" y="3" width="12" height="11" rx="2.5" stroke="currentColor" strokeWidth="1.35" />
            <path d="M5.25 1.75v2.5M10.75 1.75v2.5M2 6.5h12M8 8.75v3.5M6.25 10.5h3.5" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
          </svg>
        </span>
        <span className="sidebar-action-label">Create routine</span>
        <span className="sidebar-action-chevron" aria-hidden="true">
          <svg width="14" height="14" viewBox="0 0 14 14" fill="none">
            <path d="M5.25 3.25L9 7l-3.75 3.75" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </span>
      </button>
    </section>

    {busy !== null && <span className="sidebar-status muted" role="status">{busy === "get" ? "Loading routine…" : busy === "delete" ? "Deleting routine…" : "Saving routine…"}</span>}
    {error !== null && <span className="sidebar-alert note warn" role="alert">{error}</span>}
    {!reviewed && <span className="sidebar-alert note warn">This routine has changed. Close the editor or confirmation and open the routine again.</span>}

    {mode === "create" && <ScheduleForm busy={busy !== null} onSave={create} onCancel={() => { setMode("view"); setError(null) }} />}
    {detail !== null && mode === "edit" && <ScheduleForm detail={detail} busy={busy !== null} stale={!reviewed} onSave={({ message, schedule }) => {
      if (reviewed) void request({ botId, agentId, operation: "update", scheduleId: detail.scheduleId, revision: detail.revision, message, schedule })
    }} onCancel={() => { setMode("view"); setError(null) }} />}

    {detail !== null && mode !== "edit" && <div className="inspector-card routine-detail">
      <div className="routine-detail-head">
        <strong>{detail.title || detail.summary || detail.scheduleId}</strong>
        <button type="button" className="routine-detail-close" disabled={blocked} aria-label="Close details" onClick={() => { setDetail(null); setError(null) }}>
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
            <path d="M3.5 3.5l9 9M12.5 3.5l-9 9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </button>
      </div>
      <p className="routine-detail-message">{detail.message}</p>
      <p className="routine-detail-meta">{timingLabel(detail.schedule)} ({detail.schedule.timezone})</p>
      {(detail.nextRunAt !== null || detail.lastDeliveryOutcome !== "") && (
        <p className="routine-detail-meta">
          {detail.nextRunAt !== null && <>Next: <time dateTime={detail.nextRunAt}>{localDateTime(detail.nextRunAt)}</time></>}
          {detail.nextRunAt !== null && detail.lastDeliveryOutcome !== "" && " · "}
          {detail.lastDeliveryOutcome !== "" && <>Last: {detail.lastDeliveryOutcome}</>}
        </p>
      )}
      {mode === "delete" ? <div className="routine-delete-box" role="group" aria-label="Delete routine confirmation">
        <p>Delete this routine? It will stop running.</p>
        <div className="routine-actions">
          <button type="button" className="danger" disabled={busy !== null || !reviewed} onClick={() => void request({
            botId, agentId, operation: "delete", scheduleId: detail.scheduleId, revision: detail.revision,
          })}>Confirm delete</button>
          <button type="button" className="quiet" disabled={busy !== null} onClick={() => { setMode("view"); setError(null) }}>Cancel</button>
        </div>
      </div> : <div className="routine-actions">
        <button type="button" disabled={blocked || !reviewed} onClick={() => { setError(null); setMode("edit") }}>Edit routine</button>
        <button type="button" className="danger-quiet" disabled={blocked || !reviewed} onClick={() => { setError(null); setMode("delete") }}>Delete routine</button>
      </div>}
    </div>}

    <section className="sidebar-section">
      <h3 className="sidebar-section-title">Routines</h3>
      {listError !== null ? (
        <div className="inspector-card sidebar-empty"><span className="note warn" role="alert">{listError}</span></div>
      ) : rows.length === 0 ? (
        <div className="inspector-card sidebar-empty"><span className="muted">No routines yet.</span></div>
      ) : (
        <div className="inspector-card">
          <ul className="routine-list">
            {rows.map((row) => {
              const label = rowLabel(row)
              return <li key={row.scheduleId} className={`routine-row${detail?.scheduleId === row.scheduleId ? " is-selected" : ""}`}>
                <div className="routine-row-main">
                  <button type="button" className="routine-row-title" disabled={blocked} onClick={() => {
                    setDetail(null)
                    void request({ botId, agentId, operation: "get", scheduleId: row.scheduleId })
                  }}>{label}</button>
                  <span className="routine-row-sub">{rowSubtitle(row)}</span>
                </div>
                <button type="button" className="routine-switch" aria-pressed={row.enabled} disabled={blocked || conflicts.has(row.scheduleId)}
                  aria-label={`${row.enabled ? "Pause" : "Resume"} ${label}`} onClick={() => void request({
                    botId, agentId, operation: "set_enabled", scheduleId: row.scheduleId, revision: row.revision, enabled: !row.enabled,
                  })}>
                  <span className="routine-switch-thumb" aria-hidden="true" />
                </button>
              </li>
            })}
          </ul>
        </div>
      )}
    </section>
  </div>
}
