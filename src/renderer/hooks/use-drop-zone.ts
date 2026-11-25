// Dragging files over a part of the window: whether something is being dragged over it, and what happens on the drop. The files go to `onFiles` as `File`s: the
// page cannot read a path from them (the preload resolves it for the main process), so all it can do is pass them on.
import { useCallback, useState, type DragEvent } from "react"

export interface DropZone {
  dragging: boolean
  handlers: {
    onDragEnter(event: DragEvent): void
    onDragOver(event: DragEvent): void
    onDragLeave(event: DragEvent): void
    onDrop(event: DragEvent): void
  }
}

const hasFiles = (event: DragEvent): boolean => Array.from(event.dataTransfer.types).includes("Files")

/** `accepts`: files can be attached here now. A drop that is not accepted is still caught (the window must never navigate to it) and `onRefused` says why. */
export function useDropZone(accepts: boolean, onFiles: (files: File[]) => void, onRefused: () => void): DropZone {
  const [dragging, setDragging] = useState(false)
  // The innermost zone takes the drag: a group view inside the window's own zone is the only one that answers.
  const onDragEnter = useCallback((event: DragEvent) => { if (hasFiles(event)) { event.preventDefault(); event.stopPropagation(); setDragging(true) } }, [])
  const onDragOver = useCallback((event: DragEvent) => { if (hasFiles(event)) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = accepts ? "copy" : "none" } }, [accepts])
  const onDragLeave = useCallback((event: DragEvent) => { if (!(event.currentTarget as Node).contains(event.relatedTarget as Node | null)) setDragging(false) }, [])
  const onDrop = useCallback((event: DragEvent) => {
    if (!hasFiles(event)) return
    event.preventDefault()
    event.stopPropagation()
    setDragging(false)
    if (accepts) onFiles(Array.from(event.dataTransfer.files)); else onRefused()
  }, [accepts, onFiles, onRefused])
  return { dragging, handlers: { onDragEnter, onDragOver, onDragLeave, onDrop } }
}
