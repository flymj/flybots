import { useMemo, type MouseEvent } from "react"
import { renderMarkdown } from "../state/markdown.ts"

export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text])
  // Links never navigate the app window: they go to the system browser through the main process, which accepts only
  // http and https.
  const onClick = (event: MouseEvent<HTMLDivElement>): void => {
    const anchor = (event.target as HTMLElement).closest("a")
    if (anchor === null) return
    event.preventDefault()
    const href = anchor.getAttribute("href")
    if (href !== null) void window.flybots.openExternal(href)
  }
  return <div className="markdown" onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
}
