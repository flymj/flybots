/** The time a person spoke: a small muted line under their own bubble (the same hour:minute words as an Agent's author line). Nothing when the time is unknown. */
export function UserTime({ at }: { at: number }) {
  if (!(at > 0) || !Number.isFinite(at)) return null
  const date = new Date(at)
  if (Number.isNaN(date.getTime())) return null
  return <time dateTime={date.toISOString()} title={date.toLocaleString()} className="user-time muted">{date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
}
