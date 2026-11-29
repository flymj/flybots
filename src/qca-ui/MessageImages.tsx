import { createContext, useState, type ComponentType } from "react"
import type { QcaMessage } from "./model.ts"

// Only the native mobile entry provides an image-capable Markdown renderer.
export const MobileMarkdown = createContext<ComponentType<{ text: string }> | null>(null)

export function MessageImages({ images, label }: { images: QcaMessage["images"]; label: string }) {
  return <>{images?.map((image, index) =>
    /^[a-f0-9]{64}$/.test(image.id) && <Preview key={image.id + index} image={image} label={label} />)}</>
}

function Preview({ image, label }: { image: NonNullable<QcaMessage["images"]>[number]; label: string }) {
  const [failed, setFailed] = useState(false)
  return failed ? <small>Image unavailable. Reopen the conversation to reload it.</small>
    : <img className="qca-image-preview" src={`flybots-preview://image/${image.id}`} alt={label}
      width={image.width} height={image.height} loading="lazy" onError={() => setFailed(true)} />
}
