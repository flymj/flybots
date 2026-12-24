import MarkdownIt from "markdown-it"
import { useMemo, useRef, useState } from "react"
import { useMath } from "../renderer/components/math.ts"
import { mathPlugin } from "../renderer/state/math.ts"
import { ImageViewer } from "./MessageImages.tsx"

const SVG_LIMIT = 96 * 1024
const PNG_LIMIT = 1_400_000
const SVG_NAMESPACE = "http://www.w3.org/2000/svg"
const svgElements = new Set("svg g defs title desc path circle ellipse line polygon polyline rect text tspan textPath clipPath mask marker pattern linearGradient radialGradient stop symbol use".split(" "))
const svgAttributes = new Set("id viewBox preserveAspectRatio width height x y dx dy x1 x2 y1 y2 cx cy r rx ry d points transform rotate opacity fill fill-opacity fill-rule stroke stroke-width stroke-opacity stroke-dasharray stroke-dashoffset stroke-linecap stroke-linejoin stroke-miterlimit color font-family font-size font-weight font-style text-anchor dominant-baseline alignment-baseline textLength lengthAdjust letter-spacing offset gradientUnits gradientTransform spreadMethod fx fy fr stop-color stop-opacity clip-path clip-rule clipPathUnits mask maskUnits maskContentUnits marker-start marker-mid marker-end markerWidth markerHeight markerUnits orient refX refY patternUnits patternContentUnits patternTransform href".split(" "))

const markdown = new MarkdownIt({ html: false, linkify: false, breaks: true, typographer: false }).use(mathPlugin)
const svgAtStart = /^<svg(?=[\s/>])[\s\S]*?<\/svg\s*>/iu

markdown.inline.ruler.before("text", "mobile_svg", (state, silent) => {
  if (state.src.slice(state.pos, state.pos + 4) !== "<svg") return false
  const source = svgAtStart.exec(state.src.slice(state.pos, Math.min(state.posMax, state.pos + SVG_LIMIT)))?.[0]
  if (source === undefined) return false
  if (!silent) state.push("mobile_svg", "", 0).content = source
  state.pos += source.length
  return true
})

markdown.block.ruler.before("paragraph", "mobile_svg", (state, startLine, endLine, silent) => {
  const start = state.bMarks[startLine]! + state.tShift[startLine]!
  if (state.src.slice(start, start + 4) !== "<svg") return false
  const last = state.eMarks[endLine - 1] ?? start
  const source = svgAtStart.exec(state.src.slice(start, Math.min(last, start + SVG_LIMIT)))?.[0]
  if (source === undefined) return false
  const end = start + source.length
  let nextLine = startLine
  while (nextLine < endLine && state.eMarks[nextLine]! < end) nextLine += 1
  if (nextLine === endLine || state.src.slice(end, state.eMarks[nextLine]!).trim() !== "") return false
  if (!silent) {
    const image = state.push("mobile_svg", "", 0)
    image.content = source
    image.map = [startLine, nextLine + 1]
    state.line = nextLine + 1
  }
  return true
})

function escapeXml(text: string): string {
  return text.replace(/&/gu, "&amp;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;").replace(/"/gu, "&quot;")
}

/** Rebuild a bounded, static SVG. The result is used only as an image source. */
export function mobileSvgSource(source: string): string | undefined {
  if (typeof DOMParser === "undefined" || source.length > SVG_LIMIT) return
  // Accept a single standard XML declaration, retaining no processing instructions.
  const markup = source.trim().replace(/^<\?xml\s+version\s*=\s*(?:"1\.[01]"|'1\.[01]')(?:\s+encoding\s*=\s*(?:"UTF-8"|'UTF-8'))?(?:\s+standalone\s*=\s*(?:"(?:yes|no)"|'(?:yes|no)'))?\s*\?>\s*/iu, "")
  if (/<!\s*(?:doctype|entity)|<\?/iu.test(markup)) return
  const document = new DOMParser().parseFromString(markup, "image/svg+xml")
  const root = document.documentElement
  if (root?.localName !== "svg" || document.getElementsByTagName("parsererror").length > 0) return
  let remaining = 2500
  function serialize(node: Element, depth: number): string {
    if (--remaining < 0 || depth > 36) throw new Error("SVG structure limit")
    if (!svgElements.has(node.localName) || node.namespaceURI !== null && node.namespaceURI !== SVG_NAMESPACE) return ""
    const attributes = new Map<string, string>()
    function keep(key: string, raw: string) {
      const value = raw.trim()
      if (!svgAttributes.has(key) || value.length > 16_384) return
      if (key === "href" && !/^#[\w.-]+$/u.test(value)) return
      if (/url\s*\(/iu.test(value) && !/^url\(#[\w.-]+\)$/u.test(value)) return
      if (/[\\;@]/u.test(value)) return
      if (depth === 0 && (key === "width" || key === "height") && (
        !/^\d+(?:\.\d+)?(?:px|pt|%)?$/u.test(value) || Number.parseFloat(value) > 3072
      )) return
      attributes.set(key, value)
    }
    for (const attribute of Array.from(node.attributes)) {
      if (attribute.name === "style") {
        // Translate the supported presentation declarations to attributes. No CSS is copied.
        for (const declaration of attribute.value.split(";")) {
          const colon = declaration.indexOf(":")
          const name = declaration.slice(0, colon).trim()
          if (colon > 0 && /^(fill|stroke|font|text|opacity|color|stop-|letter-spacing)/u.test(name)) {
            keep(name, declaration.slice(colon + 1))
          }
        }
      } else keep(attribute.localName, attribute.value)
    }
    const safeAttributes = Array.from(attributes, ([key, value]) => ` ${key}="${escapeXml(value)}"`).join("")
    const body = Array.from(node.childNodes).map(child => child.nodeType === 1
      ? serialize(child as Element, depth + 1)
      : child.nodeType === 3 || child.nodeType === 4 ? escapeXml(child.textContent ?? "") : "").join("")
    return `<${node.localName}${depth === 0 ? ` xmlns="${SVG_NAMESPACE}"` : ""}${safeAttributes}>${body}</${node.localName}>`
  }
  try {
    const safe = serialize(root, 0)
    if (!safe) return
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(safe)}`
  } catch { return }
}

export function mobilePngSource(url: string): string | undefined {
  if (url.length > PNG_LIMIT || !/^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/u.test(url)) return
  try {
    const header = atob(url.slice("data:image/png;base64,".length, "data:image/png;base64,".length + 32))
    if (header.slice(12, 16) !== "IHDR") return
    const bytes = Uint8Array.from(header, character => character.charCodeAt(0))
    const view = new DataView(bytes.buffer)
    const width = view.getUint32(16)
    const height = view.getUint32(20)
    if (width > 0 && height > 0 && width * height <= 16_000_000) return url
  } catch { /* Invalid data is displayed as text. */ }
}

function externalLink(value: unknown, httpsOnly = false): string | undefined {
  if (typeof value !== "string" || !value || value.length > 4096) return
  try {
    const url = new URL(value)
    if (!url.username && !url.password && (url.protocol === "https:" || !httpsOnly && url.protocol === "http:")) return url.href
  } catch { /* Relative and invalid links are not rendered as anchors. */ }
}

type Preview = { src: string; label: string }

function image(src: string, label: string, previews?: unknown): string {
  const img = `<img class="qca-mobile-answer-image" src="${escapeXml(src)}" alt="${escapeXml(label)}" loading="lazy" decoding="async" referrerpolicy="no-referrer" draggable="false">`
  if (!Array.isArray(previews)) return img
  const id = previews.push({ src, label }) - 1
  return `<button type="button" class="qca-image-button" data-preview="${id}" aria-label="View ${escapeXml(label)}">${img}</button>`
}

function insideLink(tokens: readonly { type: string }[], index: number): boolean {
  for (let cursor = index - 1; cursor >= 0; cursor -= 1) {
    const type = tokens[cursor]!.type
    if (type === "link_close") break
    if (type === "link_open") return true
  }
  return false
}

markdown.renderer.rules.link_open = (tokens, index, options, _env, renderer) => {
  const token = tokens[index]!
  const href = externalLink(token.attrGet("href"))
  if (href === undefined) return "<a>"
  // Renderer attrs are escaped by markdown-it, including URLs and link titles.
  token.attrSet("href", href)
  token.attrSet("target", "_blank")
  token.attrSet("rel", "noopener noreferrer")
  return renderer.renderToken(tokens, index, options)
}

markdown.renderer.rules.image = (tokens, index, _options, env) => {
  const token = tokens[index]!
  const alt = token.content || "Image"
  const value = token.attrGet("src") ?? ""
  const png = typeof value === "string" ? mobilePngSource(value) : undefined
  if (png) return image(png, alt, insideLink(tokens, index) ? undefined : env?.previews)
  const external = externalLink(value, true)
  if (!external) return escapeXml(alt)
  // An image inside a link already has a destination. Keep its label and avoid nested anchors.
  if (insideLink(tokens, index)) return escapeXml(alt)
  return `<a class="qca-mobile-external-image" href="${escapeXml(external)}" target="_blank" rel="noopener noreferrer">Open image · ${escapeXml(alt)}</a>`
}

const defaultFence = markdown.renderer.rules.fence!
markdown.renderer.rules.fence = (tokens, index, options, env, renderer) => {
  const token = tokens[index]!
  const source = /^svg(?:\s|$)/iu.test(token.info.trim()) ? mobileSvgSource(token.content) : undefined
  return source ? image(source, "SVG illustration", env?.previews) : defaultFence(tokens, index, options, env, renderer)
}

markdown.renderer.rules.mobile_svg = (tokens, index, _options, env) => {
  const token = tokens[index]!
  const source = mobileSvgSource(token.content)
  if (source) return image(source, "SVG illustration", insideLink(tokens, index) ? undefined : env?.previews)
  const code = `<code>${escapeXml(token.content)}</code>`
  return token.block ? `<pre>${code}</pre>` : code
}

export function MobileAgentMarkdown({ text }: { text: string }) {
  // Raw HTML is disabled. markdown-it emits the markup; custom renderers escape
  // every attribute and use author content only in text and the image context.
  const [preview, setPreview] = useState<Preview>()
  const { html, previews } = useMemo(() => {
    const previews: Preview[] = []
    return { html: markdown.render(text, { previews }), previews }
  }, [text])
  const root = useRef<HTMLDivElement>(null)
  useMath(root, html)
  return <>
    <div ref={root} className="qca-markdown qca-mobile-markdown" dangerouslySetInnerHTML={{ __html: html }} onClick={event => {
      // The DOM supplies only a list index. Image sources come from the
      // renderer's validated PNG and static SVG paths, never an anchor.
      const button = (event.target as Element).closest<HTMLButtonElement>("button[data-preview]")
      if (button) setPreview(previews[Number(button.dataset.preview)])
    }} />
    {preview && <ImageViewer {...preview} onClose={() => setPreview(undefined)} />}
  </>
}
