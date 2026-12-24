import { useMemo, useRef, type MouseEvent } from "react"
import type { RunArtifactView } from "../../shared/model.ts"
import { renderMarkdown, type MarkdownArtifactRef } from "../state/markdown.ts"
import { useMath } from "./math.ts"

export function Markdown({
  text,
  artifacts,
  onViewArtifact,
}: {
  text: string
  artifacts?: readonly RunArtifactView[] | undefined
  onViewArtifact?: ((artifact: RunArtifactView) => void) | undefined
}) {
  const visualMap = useMemo(() => {
    if (artifacts === undefined || artifacts.length === 0) return undefined
    const map = new Map<string, MarkdownArtifactRef>()
    for (const item of artifacts) {
      if (item.kind !== "image" && item.kind !== "svg") continue
      const ref: MarkdownArtifactRef = { handle: item.handle, name: item.name }
      map.set(item.revisionId, ref)
      map.set(item.name, ref)
    }
    return map.size === 0 ? undefined : map
  }, [artifacts])
  const html = useMemo(() => renderMarkdown(text, visualMap), [text, visualMap])
  const root = useRef<HTMLDivElement>(null)
  useMath(root, html)
  // Links never navigate the app window: they go to the system browser through the main process, which accepts only
  // http and https. Inline artifact images open the in-app lightbox.
  const onClick = (event: MouseEvent<HTMLDivElement>): void => {
    const img = (event.target as HTMLElement).closest("img[data-artifact-handle]")
    if (img !== null && onViewArtifact !== undefined && artifacts !== undefined) {
      const handle = img.getAttribute("data-artifact-handle")
      const found = handle === null ? undefined : artifacts.find((item) => item.handle === handle)
      if (found !== undefined) {
        event.preventDefault()
        onViewArtifact(found)
        return
      }
    }
    const anchor = (event.target as HTMLElement).closest("a")
    if (anchor === null) return
    event.preventDefault()
    const href = anchor.getAttribute("href")
    if (href !== null) void window.flybots.openExternal(href)
  }
  return <div ref={root} className="markdown" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
}
