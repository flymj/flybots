import type { ReleaseUpdateView } from "../../shared/model.ts"

export function formatMegabytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}

export function UpdateBanner({
  update,
  dismissedKey,
  onDownload,
  onOpenPage,
  onDismiss,
}: {
  update: ReleaseUpdateView | null
  dismissedKey: string | null
  onDownload: () => void
  onOpenPage: () => void
  onDismiss: (key: string) => void
}) {
  if (update === null) return null
  if (update.state !== "available" && update.state !== "downloading" && update.state !== "installing" && update.state !== "downloaded") return null
  const releaseKey = `${update.latestVersion ?? ""}:${update.latestCommit ?? ""}`
  if (update.state === "available" && dismissedKey === releaseKey) return null

  const pct = update.sizeBytes !== null && update.sizeBytes > 0
    ? Math.min(100, Math.round((update.downloadedBytes / update.sizeBytes) * 100))
    : null
  const busy = update.state === "downloading" || update.state === "installing"

  return (
    <div role="status" className="update-banner" data-state={update.state}>
      <div className="update-banner-body">
        {update.state === "available" && (
          <>
            <strong>发现新版本 Flybots v{update.latestVersion}</strong>
            {update.sizeBytes !== null && <span className="muted"> ({formatMegabytes(update.sizeBytes)})</span>}
            {update.notes !== null && <span className="update-banner-notes"> · {update.notes}</span>}
          </>
        )}
        {update.state === "downloading" && (
          <>
            <strong>正在下载 Flybots v{update.latestVersion}</strong>
            <span className="muted">
              {pct !== null ? ` ${pct}%` : ""}
              {update.sizeBytes !== null ? ` · ${formatMegabytes(update.downloadedBytes)} / ${formatMegabytes(update.sizeBytes)}` : ""}
            </span>
          </>
        )}
        {update.state === "installing" && (
          <strong>{update.message ?? `正在校验并安装 Flybots v${update.latestVersion}…`}</strong>
        )}
        {update.state === "downloaded" && (
          <strong>{update.message ?? `Flybots v${update.latestVersion} 已下载完成。`}</strong>
        )}
      </div>
      <div className="update-banner-actions">
        {update.state === "available" && (
          <button type="button" className="primary" onClick={onDownload}>
            {update.canInstallInPlace ? "下载并安装" : "下载更新"}
          </button>
        )}
        <button type="button" className="quiet" disabled={busy} onClick={onOpenPage}>打开发布页</button>
        {!busy && (
          <button type="button" className="quiet" onClick={() => onDismiss(releaseKey)} aria-label="忽略更新提示">
            忽略
          </button>
        )}
      </div>
    </div>
  )
}
