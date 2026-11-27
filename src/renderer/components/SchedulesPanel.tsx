import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react"
import type { ScheduleDetailView, ScheduleTiming, ScheduleView } from "../../shared/model.ts"

export interface ScheduleTarget { botId: string; agentId: string; onChanged(): void }

type ScheduleRequest = Parameters<typeof window.flybots.schedule>[0]
type RoutineFields = { message: string; schedule: ScheduleTiming }

const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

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

function dateInput(value: string, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(value))
  const part = (name: Intl.DateTimeFormatPartTypes) => parts.find(({ type }) => type === name)?.value
  return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}:${part("second")}`
}

// Electron's Chromium provides Temporal. Reject ambiguous or skipped wall-clock times at DST changes.
function instantFor(value: string, timezone: string, original?: string) {
  if (original !== undefined && new Date(`${value}Z`).getTime() === new Date(`${dateInput(original, timezone)}Z`).getTime()) return original
  const { Temporal } = globalThis as typeof globalThis & {
    Temporal: { ZonedDateTime: { from(value: string, options: { disambiguation: "reject" }): { toInstant(): { toString(): string } } } }
  }
  try {
    return Temporal.ZonedDateTime.from(`${value}[${timezone}]`, { disambiguation: "reject" }).toInstant().toString()
  } catch (cause) {
    if (!(cause instanceof RangeError)) throw cause
    throw new Error(`Choose a date and time that occurs exactly once in ${timezone}.`)
  }
}

function ScheduleForm({ detail, busy, stale = false, onSave, onCancel }: {
  detail?: ScheduleDetailView; busy: boolean; stale?: boolean; onSave(fields: RoutineFields): void; onCancel(): void
}) {
  const initial = detail?.schedule
  const timezone = initial?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone
  const [kind, setKind] = useState<ScheduleTiming["kind"]>(initial?.kind ?? "daily")
  const [validation, setValidation] = useState<string | null>(null)
  const messageId = useId()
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

  return <form className="routine-form" aria-label={detail === undefined ? "Create routine" : "Edit routine"} onSubmit={submit} onInput={() => setValidation(null)} noValidate>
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
    <div className="muted">Time zone: {timezone}</div>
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
      <button type="submit" disabled={busy || stale}>Save routine</button>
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

  return <div className="cap-row routines-panel" aria-busy={busy !== null}>
    <strong>Routines</strong>
    <button type="button" disabled={blocked} onClick={() => {
      setDetail(null)
      setError(null)
      createAttempt.current = null
      setMode("create")
    }}>Create routine</button>
    {listError !== null ? <span className="note warn" role="alert">{listError}</span> : rows.length === 0 && <span className="muted">No routines yet.</span>}
    {rows.length > 0 && <ul className="cap-schedules">
      {rows.map((row) => <li key={row.scheduleId}>
        <button type="button" className="quiet routine-name" disabled={blocked} onClick={() => {
          setDetail(null)
          void request({ botId, agentId, operation: "get", scheduleId: row.scheduleId })
        }}>{row.summary || row.scheduleId}</button>{" "}
        <span className="chip">{row.enabled ? "Active" : "Paused"}</span>
        <button type="button" className="quiet" disabled={blocked || conflicts.has(row.scheduleId)}
          aria-label={`${row.enabled ? "Pause" : "Resume"} ${row.summary || row.scheduleId}`} onClick={() => void request({
            botId, agentId, operation: "set_enabled", scheduleId: row.scheduleId, revision: row.revision, enabled: !row.enabled,
          })}>{row.enabled ? "Pause" : "Resume"}</button>
        {row.nextRunAt !== null && <span className="muted"> · Next: <time dateTime={row.nextRunAt}>{localDateTime(row.nextRunAt)}</time></span>}
        {row.lastDeliveryOutcome !== "" && <span className="muted"> · Last: {row.lastDeliveryOutcome}</span>}
      </li>)}
    </ul>}
    {busy !== null && <span role="status">{busy === "get" ? "Loading routine…" : busy === "delete" ? "Deleting routine…" : "Saving routine…"}</span>}
    {error !== null && <span className="note warn" role="alert">{error}</span>}
    {mode === "create" && <ScheduleForm busy={busy !== null} onSave={create} onCancel={() => { setMode("view"); setError(null) }} />}
    {detail !== null && mode === "edit" && <ScheduleForm detail={detail} busy={busy !== null} stale={!reviewed} onSave={({ message, schedule }) => {
      if (reviewed) void request({ botId, agentId, operation: "update", scheduleId: detail.scheduleId, revision: detail.revision, message, schedule })
    }} onCancel={() => { setMode("view"); setError(null) }} />}
    {!reviewed && <span className="note warn">This routine has changed. Close the editor or confirmation and open the routine again.</span>}
    {detail !== null && mode !== "edit" && <div className="routine-detail">
      <strong>{detail.summary || detail.scheduleId}</strong>
      <p>{detail.message}</p>
      <p>{timingLabel(detail.schedule)} ({detail.schedule.timezone})</p>
      {mode === "delete" ? <div role="group" aria-label="Delete routine confirmation">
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
        <button type="button" className="quiet" disabled={blocked} onClick={() => { setDetail(null); setError(null) }}>Close details</button>
      </div>}
    </div>}
  </div>
}
