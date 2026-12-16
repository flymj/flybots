/** The time a person spoke: a small muted line under their own bubble (the same hour:minute words as an Agent's author line). Nothing when the time is unknown. */
export function UserTime({ at }: { at: number }) {
  if (!(at > 0) || !Number.isFinite(at)) return null
  return <time dateTime={new Date(at).toISOString()} className="user-time muted">{new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}</time>
}
