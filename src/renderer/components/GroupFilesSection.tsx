import { useState } from "react"
import { engineWords } from "../../shared/engine-words.ts"
import { FILE_RETENTIONS, NO_GROUP_FILES, RETENTION_WORDS, formatBytes, type FileRetention, type GroupFilesPatch } from "../../shared/attachments.ts"
import type { GroupDetailView } from "../../shared/groups.ts"

/** What an admin may pick (the engine's own bounds are 64 KB to 100 MB a file and 1 MB to 10 GB a group; a value outside the list is shown as it is). */
export const FILE_LIMIT_CHOICES: readonly number[] = [5, 10, 25, 50, 100].map((mb) => mb * 1024 * 1024)
export const QUOTA_CHOICES: readonly number[] = [100 * 1024 * 1024, 500 * 1024 * 1024, 1024 ** 3, 5 * 1024 ** 3, 10 * 1024 ** 3]

/** How full the group's file store is, as a fraction (never above 1). */
export const usedFraction = (used: number, quota: number): number => (quota <= 0 ? 0 : Math.min(1, Math.max(0, used / quota)))

function Choice({ label, value, choices, disabled, onPick }: { label: string; value: number; choices: readonly number[]; disabled: boolean; onPick(value: number): void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <select aria-label={label} value={value} disabled={disabled} onChange={(event) => onPick(Number(event.target.value))}>
        {!choices.includes(value) && <option value={value}>{formatBytes(value)}</option>}
        {choices.map((choice) => <option key={choice} value={choice}>{formatBytes(choice)}</option>)}
      </select>
    </label>
  )
}

/**
 * The Files section of the members panel: what the group holds against its quota (a bar and the words), the largest file, and how long files are kept. Only an
 * admin changes them (the engine decides; its refusal is shown); everyone else reads them. An engine without group files says so and offers nothing.
 */
export function GroupFilesSection({ detail, admin, blocked, onChange }: { detail: GroupDetailView; admin: boolean; blocked: string | null; onChange(patch: GroupFilesPatch): Promise<string | null> }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const files = detail.files
  const run = async (patch: GroupFilesPatch): Promise<void> => {
    setBusy(true); setError(null)
    try { setError(await onChange(patch)) } finally { setBusy(false) }
  }
  if (!files.supported) {
    return <section className="group-files" aria-label="Files"><h3 className="card-title">Files</h3><p className="note quiet" role="status">{engineWords(NO_GROUP_FILES)}</p></section>
  }
  const fraction = usedFraction(files.usedBytes, files.quotaBytes)
  const editable = admin && blocked === null
  return (
    <section className="group-files" aria-label="Files">
      <h3 className="card-title">Files</h3>
      <div className="usage" role="group" aria-label="Space used">
        <div className="usage-bar" role="progressbar" aria-valuemin={0} aria-valuemax={files.quotaBytes} aria-valuenow={Math.min(files.usedBytes, files.quotaBytes)} aria-label="Space used by the group's files">
          <div className={`usage-fill${fraction >= 0.9 ? " nearly-full" : ""}`} style={{ width: `${Math.round(fraction * 100)}%` }} />
        </div>
        <p className="muted usage-words">{formatBytes(files.usedBytes)} of {formatBytes(files.quotaBytes)} used by {files.blobs} {files.blobs === 1 ? "file" : "files"} this computer holds.</p>
      </div>
      <Choice label="Largest file" value={files.maxFileBytes} choices={FILE_LIMIT_CHOICES} disabled={busy || !editable} onPick={(maxFileBytes) => void run({ maxFileBytes })} />
      <Choice label="Space for the group's files" value={files.quotaBytes} choices={QUOTA_CHOICES} disabled={busy || !editable} onPick={(quotaBytes) => void run({ quotaBytes })} />
      <label className="field">
        <span>How long files are kept</span>
        <select aria-label="How long files are kept" value={files.retention} disabled={busy || !editable} onChange={(event) => void run({ retention: event.target.value as FileRetention })}>
          {FILE_RETENTIONS.map((value) => <option key={value} value={value}>{RETENTION_WORDS[value]}</option>)}
        </select>
      </label>
      {!admin && <p className="muted">Only a group admin can change these.</p>}
      {admin && blocked !== null && <p className="note warn" role="status">{blocked}. These limits wait for that machine.</p>}
      <p className="muted">A file removed from a message is deleted from this group on every computer that holds it as each one next syncs; a copy someone already saved stays with them.</p>
      {error !== null && <p className="note warn" role="alert">{error}</p>}
    </section>
  )
}
