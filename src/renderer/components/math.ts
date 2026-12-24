import katex from "katex"
import "katex/contrib/mhchem"
import { useLayoutEffect, useRef, type RefObject } from "react"

// Typesets the formulas renderMarkdown marked. KaTeX builds the elements in the page (it sets each style through the
// DOM), because the pages' CSP refuses the style attributes its HTML string would carry.

const LENGTH_LIMIT = 20_000

// Commands models use that KaTeX does not have.
const MACROS: Record<string, string> = {
  "\\mbox": "\\text{#1}",
  "\\textsc": "\\text{#1}",
  "\\mathds": "\\mathbf{#1}",
  "\\mathbbm": "\\mathbf{#1}",
  "\\hdots": "\\ldots",
  "\\ref": "\\text{#1}",
  "\\eqref": "(\\text{#1})",
  "\\intertext": "\\text{#1}\\\\",
  "\\slashed": "\\not{#1}",
  "\\E": "\\mathbb{E}",
  "\\abs": "\\left|#1\\right|",
  "\\norm": "\\left\\|#1\\right\\|",
  "\\dv": "\\frac{d #1}{d #2}",
  "\\pdv": "\\frac{\\partial #1}{\\partial #2}",
}

function repair(tex: string): string {
  let out = tex.replace(/[\u200b-\u200d\u2060\ufeff]/gu, "")
    .replace(/\\label\s*\{[^{}]*\}/gu, "")
    .replace(/\\begin\{eqnarray\*?\}/gu, "\\begin{array}{rcl}").replace(/\\end\{eqnarray\*?\}/gu, "\\end{array}")
    .replace(/\\(begin|end)\{multline\*?\}/gu, "\\$1{gathered}")
    // A bare % starts a comment and would swallow the rest of the line; after a number it is a percent sign.
    .replace(/(\d\s*)%/gu, "$1\\%")
    .replace(/\\text(bf|it|rm|tt)?\{([^{}$]*)\}/gu, (_all, face: string | undefined, text: string) =>
      `\\text${face ?? ""}{${text.replace(/(?<!\\)[_&#%]/gu, "\\$&")}}`)
  if (!/\\(?:def|(?:re)?newcommand)/u.test(out)) out = out.replace(/(?<!\\)#/gu, "\\#")
  return out
}

/** Builds one formula, or null when KaTeX cannot read it in any of the forms tried. */
export function typeset(tex: string, display: boolean): Element | null {
  if (tex.length > LENGTH_LIMIT) return null
  const source = repair(tex)
  const forms = /&|\\\\/u.test(source) ? [source, `\\begin{aligned}${source}\\end{aligned}`] : [source]
  // An inline formula may still hold what only display mode allows (align, \tag).
  for (const displayMode of display ? [true] : [false, true]) {
    for (const form of forms) {
      const holder = document.createElement("span")
      try {
        katex.render(form, holder, { displayMode, strict: "ignore", trust: false, throwOnError: true, maxSize: 20, macros: { ...MACROS } })
        return holder.firstElementChild
      } catch { /* The next form, or the source as it was written. */ }
    }
  }
  return null
}

/** Typesets the formulas in `ref` whenever `html` changes. A formula KaTeX cannot read keeps its source on show. */
export function useMath(ref: RefObject<HTMLElement | null>, html: string): void {
  // A streaming reply replaces its markup many times a second: formulas already built are moved into the new one.
  const built = useRef(new Map<string, Element[]>())
  useLayoutEffect(() => {
    const next = new Map<string, Element[]>()
    for (const place of ref.current?.querySelectorAll<HTMLElement>("[data-math]") ?? []) {
      const tex = place.dataset.math!
      const display = place.classList.contains("math-display")
      const key = `${display ? "d" : "i"}${tex}`
      const formula = built.current.get(key)?.pop() ?? typeset(tex, display)
      if (formula === null) { place.classList.add("math-unread"); continue }
      place.replaceChildren(formula)
      next.set(key, [...next.get(key) ?? [], formula])
    }
    built.current = next
  }, [ref, html])
}
