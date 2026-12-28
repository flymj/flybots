interface Props {
  configured: boolean
  /** Name of the chat provider whose key is used. */
  shared: string | undefined
  /** Chat providers on the same server whose key could be used instead. */
  sources: ReadonlyArray<{ providerId: string; label: string }>
  canManage: boolean
  busy: boolean
  onRotate(): void
  onShare?: ((providerId: string) => void) | undefined
}

/** The key of a picture or voice provider: its own, or a chat provider's. */
export function KeyLine({ configured, shared, sources, canManage, busy, onRotate, onShare }: Props) {
  const state = shared === undefined ? (configured ? "已保存" : "还没有") : configured ? `用的是“${shared}”的密钥` : `“${shared}”已经没有可用的密钥`
  return <div className="settings-foot">
    <span>API 密钥 <span className="muted">{state}</span></span>
    {canManage && <span className="settings-actions">
      {shared === undefined && onShare !== undefined && sources.map((p) => <button key={p.providerId} type="button" disabled={busy} onClick={() => onShare(p.providerId)}>改用“{p.label}”的密钥</button>)}
      <button type="button" disabled={busy} onClick={onRotate}>{shared !== undefined ? "另外输入密钥…" : configured ? "更换密钥…" : "输入密钥…"}</button>
    </span>}
  </div>
}
