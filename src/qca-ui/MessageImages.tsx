import { createContext, useState, type ComponentType } from "react"
import { Icon } from "../shared/Icon.tsx"
import { QcaModal } from "./AccountPanel.tsx"
import type { QcaMessage } from "./model.ts"

// Only the native mobile entry provides an image-capable Markdown renderer.
export const MobileMarkdown = createContext<ComponentType<{ text: string }> | null>(null)

export function MessageImages({ images, label }: { images: QcaMessage["images"]; label: string }) {
  return <>{images?.map((image, index) =>
    /^[a-f0-9]{64}$/.test(image.id) && <Preview key={image.id + index} image={image} label={label} />)}</>
}

function Preview({ image, label }: { image: NonNullable<QcaMessage["images"]>[number]; label: string }) {
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState(false)
  const src = `flybots-preview://image/${image.id}`
  return failed ? <small>Image unavailable. Reopen the conversation to reload it.</small>
    : <>
      <button type="button" className="qca-image-button" aria-label={`View ${label}`} onClick={() => setOpen(true)}>
        <img className="qca-image-preview" src={src} alt={label}
          width={image.width} height={image.height} loading="lazy" onError={() => setFailed(true)} />
      </button>
      {open && <ImageViewer src={src} label={label} onClose={() => setOpen(false)} />}
    </>
}

// Only re-display an already approved image source. The view has no path,
// download, canvas or other read-back access to a native image.
export function ImageViewer({ src, label, onClose }: { src: string; label: string; onClose: () => void }) {
  const [zoomed, setZoomed] = useState(false)
  const [failed, setFailed] = useState(false)
  return <QcaModal label="Image preview" onClose={onClose}>
    <div className="image-viewer">
      <div className="image-toolbar">
        <span>{label}</span>
        <button type="button" className="icon-btn plain" aria-label={zoomed ? "Fit image" : "Zoom in"}
          onClick={() => setZoomed(!zoomed)} disabled={failed}>
          <Icon name={zoomed ? "zoom-out" : "zoom-in"} size={20} />
        </button>
        <button type="button" className="icon-btn plain" aria-label="Close image" onClick={onClose}><Icon name="close" size={20} /></button>
      </div>
      <div className={`image-canvas${zoomed ? " zoomed" : ""}`} tabIndex={zoomed ? 0 : undefined}>
        {failed ? <p role="alert">Image unavailable. Reopen the conversation to reload it.</p>
          : <img src={src} alt={label} onError={() => setFailed(true)} draggable={false} referrerPolicy="no-referrer" />}
      </div>
    </div>
  </QcaModal>
}
