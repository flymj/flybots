// Files and pictures in the composer and in messages (phase G4). Pure markup over what the main process gave the page: handles, names, sizes, words.
// A picture is drawn from `flybots-blob://<handle>` and nothing else; every other file is a chip. The page never holds a path, a hash or bytes.
import { useEffect, useState } from "react"
import { blobUrl, formatBytes, shownFiles, type GroupAttachmentView, type StagedView } from "../../shared/attachments.ts"
import { Icon } from "../../shared/Icon.tsx"
import { pictureGrid, progressWords, saveAllKey, type ProgressMap } from "../state/attachments.ts"

const FileGlyph = () => (
  <svg className="file-glyph" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true"><path d="M4 1.5h5.5L13 5v9.5H4z" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" /><path d="M9.5 1.5V5H13" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" /></svg>
)

/** One picture, drawn through the protocol. `alt` is the file's name. */
export function Picture({ handle, name, className = "" }: { handle: string; name: string; className?: string }) {
  return <img className={`picture ${className}`} src={blobUrl(handle)} alt={name} loading="lazy" draggable={false} />
}

// ---------------------------------------------------------------- the composer

interface ChipsProps {
  staged: readonly StagedView[]
  progress: ProgressMap
  /** Sending is in progress: the chips cannot be changed. */
  locked?: boolean
  /** Show the "Agents must not learn from this file" choice (groups only). */
  privacy?: boolean
  onRemove(handle: string): void
  onPrivate?(handle: string, value: boolean): void
}

/** The files waiting to be sent: a thumbnail (or a file glyph), the name, size and type, the upload's progress, remove, and the private choice. */
export function StagedChips({ staged, progress, locked = false, privacy = false, onRemove, onPrivate }: ChipsProps) {
  if (staged.length === 0) return null
  return (
    <ul className="staged-list" aria-label={`${staged.length} ${staged.length === 1 ? "file" : "files"} ready to send`}>
      {staged.map((item) => {
        const state = progress[item.handle]
        return (
          <li key={item.handle} className={`staged-chip ${item.kind}`} data-handle={item.handle}>
            {item.previewHandle !== undefined ? <Picture handle={item.previewHandle} name="" className="staged-preview" /> : <span className="staged-icon"><FileGlyph /></span>}
            <span className="staged-body">
              <span className="staged-name" title={item.name}>{item.name}</span>
              <span className="staged-meta muted">{item.typeWords} · {formatBytes(item.size)}{state !== undefined && <> · <span role="status">{progressWords(state)}</span></>}</span>
              {state !== undefined && state.sent < state.total && <progress className="staged-progress" max={state.total} value={state.sent} aria-label={`Sending ${item.name}`} />}
              {privacy && onPrivate !== undefined && (
                <label className="staged-private muted" title="The group's Agents still see the file in this conversation; they just do not keep notes that rest on it.">
                  <input type="checkbox" checked={item.private} disabled={locked} onChange={(event) => onPrivate(item.handle, event.target.checked)} /> Agents must not learn from this file
                </label>
              )}
            </span>
            <button type="button" className="staged-remove" aria-label={`Remove ${item.name}`} title="Remove" disabled={locked} onClick={() => onRemove(item.handle)}>×</button>
          </li>
        )
      })}
    </ul>
  )
}

// ---------------------------------------------------------------- messages

export interface FileActions {
  /** Opens a picture in the lightbox. */
  view(attachment: GroupAttachmentView): void
  save(handle: string): void
  /** Saves all of these as one ZIP. */
  saveAll(handles: readonly string[]): void
  open(handle: string): void
  remove(handle: string): void
  /** Handles being worked on (a save, an open or a removal in progress), and the `saveAllKey` of a ZIP being saved. */
  busy: ReadonlySet<string>
}

/** Up to four thumbnails in a grid, the last tile carrying "+N" for the rest. A tile opens the picture. */
export function PictureGrid({ pictures, onView }: { pictures: readonly GroupAttachmentView[]; onView(attachment: GroupAttachmentView): void }) {
  const grid = pictureGrid(pictures.length)
  if (grid === null) return null
  return (
    <div className={`picture-grid layout-${grid.layout}${grid.more > 0 ? " has-more" : ""}`} role="group" aria-label={`${pictures.length} ${pictures.length === 1 ? "picture" : "pictures"}`}>
      {grid.tiles.map((index) => {
        const picture = pictures[index]!
        const last = index === grid.tiles.length - 1 && grid.more > 0
        const ratio = picture.width !== undefined && picture.height !== undefined && grid.layout === 1 ? { aspectRatio: `${picture.width} / ${picture.height}` } : undefined
        return (
          <button key={picture.handle} type="button" className="picture-tile" style={ratio} title={`${picture.name} · ${formatBytes(picture.size)}`} aria-label={`Open ${picture.name}${last ? ` (and ${grid.more} more)` : ""}`} onClick={() => onView(picture)}>
            {/* A picture with no inline thumbnail is drawn from the file itself (served by the main process at the size it is). */}
            <Picture handle={picture.thumbHandle ?? picture.handle} name={picture.name} />
            {last && <span className="picture-more" aria-hidden="true">+{grid.more}</span>}
          </button>
        )
      })}
    </div>
  )
}

/** A file that is not drawn as a picture, as one small chip: its name opens it, the arrow saves it, and Remove is there for those who may. */
export function FileChip({ file, actions, mayRemove }: { file: GroupAttachmentView; actions: FileActions; mayRemove: boolean }) {
  const [asking, setAsking] = useState(false)
  const busy = actions.busy.has(file.handle)
  const about = `${file.typeWords} · ${formatBytes(file.size)}`
  return (
    <div className="file-chip" data-kind={file.kind} aria-busy={busy}>
      <button type="button" className="file-chip-open" title={`${file.name}\n${about}`} aria-label={`Open ${file.name}, ${about}`} disabled={busy} onClick={() => file.kind === "image" ? actions.view(file) : actions.open(file.handle)}>
        <Icon name={file.kind === "image" ? "image" : "file"} size={15} />
        <span className="file-chip-name">{file.name}</span>
        <span className="file-chip-meta muted">{formatBytes(file.size)}</span>
      </button>
      {file.private === true && <span className="file-chip-meta muted" title="The group's Agents do not keep notes that rest on this file.">private</span>}
      <button type="button" className="file-chip-action" title="Save as…" aria-label={`Save ${file.name} as…`} disabled={busy} onClick={() => actions.save(file.handle)}><Icon name="download" size={15} /></button>
      {mayRemove && !asking && <button type="button" className="file-chip-action" title="Remove file" aria-label={`Remove file ${file.name}`} disabled={busy} onClick={() => setAsking(true)}><Icon name="close" size={14} /></button>}
      {mayRemove && asking && (
        <span className="file-remove-ask" role="group" aria-label={`Remove ${file.name}?`}>
          Remove it for everyone? <button type="button" className="quiet" disabled={busy} onClick={() => { setAsking(false); actions.remove(file.handle) }}>Remove</button> <button type="button" className="quiet" onClick={() => setAsking(false)}>Keep</button>
        </span>
      )}
    </div>
  )
}

/** The files of one message side by side, folded past a few, and one ZIP of everything the message carries (`all`: its pictures too) when that is more than one file. */
export function FileStrip({ files, all, actions, mayRemove }: { files: readonly GroupAttachmentView[]; all: readonly GroupAttachmentView[]; actions: FileActions; mayRemove: boolean }) {
  const [open, setOpen] = useState(false)
  const shown = open ? files.length : shownFiles(files.length)
  const handles = all.map((file) => file.handle)
  const saving = actions.busy.has(saveAllKey(handles))
  if (files.length === 0 && all.length < 2) return null
  return (
    <div className="file-strip">
      {files.slice(0, shown).map((file) => <FileChip key={file.handle} file={file} actions={actions} mayRemove={mayRemove} />)}
      {(shown < files.length || open) && <button type="button" className="file-strip-button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show fewer" : `+${files.length - shown} more`}</button>}
      {all.length > 1 && <button type="button" className="file-strip-button" title="Save all of them as one ZIP file" disabled={saving} onClick={() => actions.saveAll(handles)}><Icon name="download" size={15} />{saving ? "Saving ZIP…" : `Save all ${all.length} (ZIP)`}</button>}
    </div>
  )
}

/** What a removed file leaves in its message. */
export const RemovedFile = ({ name }: { name?: string }) => <p className="file-removed muted" role="note">{name === undefined ? "A file was removed from this message." : `File removed: ${name}`}</p>

/**
 * The attachments of one message: its pictures as a grid (a removed picture is a placeholder, not a hole), its other files as a strip of chips. `removed(handle)`: the log says it
 * was removed; `lostSome`: the message lost a file this window holds no handle for.
 */
export function AttachmentList({ attachments, removed, lostSome = false, mayRemove, actions }: { attachments: readonly GroupAttachmentView[]; removed(handle: string): boolean; lostSome?: boolean; mayRemove: boolean; actions: FileActions }) {
  const pictures = attachments.filter((item) => item.kind === "image" && !removed(item.handle))
  const files = attachments.filter((item) => item.kind !== "image" && !removed(item.handle))
  const gone = attachments.filter((item) => removed(item.handle))
  return (
    <div className="attachments">
      {pictures.length > 0 && <PictureGrid pictures={pictures} onView={actions.view} />}
      <FileStrip files={files} all={[...pictures, ...files]} actions={actions} mayRemove={mayRemove} />
      {gone.map((item) => <RemovedFile key={item.handle} name={item.name} />)}
      {lostSome && gone.length === 0 && <RemovedFile />}
    </div>
  )
}

const zoomLevels = [25, 50, 75, 100, 125, 150, 200, 300, 400, 600, 800]
const fitIndex = zoomLevels.indexOf(100)

export function Lightbox({ picture, onClose, onSave }: { picture: GroupAttachmentView; onClose(): void; onSave?(handle: string): void }) {
  const [level, setLevel] = useState(fitIndex)
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => { if (event.key === "Escape") onClose() }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [onClose])
  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label={picture.name} onClick={onClose}>
      <figure className="lightbox-figure" onClick={(event) => event.stopPropagation()}>
        <div className="lightbox-viewport" onClick={event => { if (event.target === event.currentTarget) onClose() }}>
          <img className="picture lightbox-picture" src={blobUrl(picture.handle)} alt={picture.name} draggable={false} style={{ zoom: zoomLevels[level]! / 100 }} />
        </div>
        <figcaption className="lightbox-caption">
          <span className="lightbox-name">{picture.name}</span> <span className="muted">{picture.typeWords}{picture.width !== undefined && picture.height !== undefined ? ` · ${picture.width}×${picture.height}` : ""} · {formatBytes(picture.size)}</span>
          <span className="lightbox-zoom">
            <button type="button" aria-label="Zoom out" disabled={level === 0} onClick={() => setLevel(level - 1)}>-</button>
            <button type="button" title="Fit to window" onClick={() => setLevel(fitIndex)}>{zoomLevels[level]}%</button>
            <button type="button" aria-label="Zoom in" disabled={level === zoomLevels.length - 1} onClick={() => setLevel(level + 1)}>+</button>
          </span>
          {onSave !== undefined && <button type="button" className="quiet" onClick={() => onSave(picture.handle)}>Save as…</button>}
          <button type="button" className="lightbox-close" autoFocus onClick={onClose}>Close</button>
        </figcaption>
      </figure>
    </div>
  )
}
