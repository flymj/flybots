import MarkdownIt from "markdown-it"
import { blobUrl } from "../../shared/attachments.ts"
import { mathPlugin } from "./math.ts"

// Raw HTML in the text is escaped (`html: false`), images are not rendered by default (the CSP blocks external URLs),
// and markdown-it's default link validation refuses javascript:, vbscript: and data: targets. The HTML it produces is
// therefore only markup of its own making, which is what makes `dangerouslySetInnerHTML` acceptable in Markdown.tsx.
const md = new MarkdownIt({ html: false, linkify: false, breaks: true, typographer: false }).use(mathPlugin)
md.disable("image")

export interface MarkdownArtifactRef {
  handle: string
  name: string
}

const escapeHtml = (value: string): string =>
  value.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;")

const mdWithArtifacts = new MarkdownIt({ html: false, linkify: false, breaks: true, typographer: false }).use(mathPlugin)
mdWithArtifacts.renderer.rules.image = (tokens, idx, _options, env) => {
  const token = tokens[idx]!
  const rawSrc = String(token.attrGet("src") ?? "").trim()
  const alt = token.content || ""
  const map = (env as { artifacts?: ReadonlyMap<string, MarkdownArtifactRef> } | undefined)?.artifacts
  if (map !== undefined && map.size > 0 && rawSrc !== "") {
    const bare = rawSrc.startsWith("artifact:") ? rawSrc.slice("artifact:".length).trim() : rawSrc
    let decoded = bare
    try { decoded = decodeURIComponent(bare) } catch { /* keep bare */ }
    const hit = map.get(bare) ?? map.get(decoded)
    if (hit !== undefined) {
      const caption = escapeHtml(alt || hit.name)
      const url = escapeHtml(blobUrl(hit.handle))
      const handle = escapeHtml(hit.handle)
      return `<figure class="markdown-artifact"><img class="picture markdown-artifact-image" src="${url}" data-artifact-handle="${handle}" alt="${caption}" loading="lazy" draggable="false" /></figure>`
    }
  }
  return escapeHtml(alt === "" ? "[image]" : `[image: ${alt}]`)
}

export function renderMarkdown(text: string, artifacts?: ReadonlyMap<string, MarkdownArtifactRef>): string {
  if (artifacts === undefined || artifacts.size === 0) return md.render(text)
  return mdWithArtifacts.render(text, { artifacts })
}
