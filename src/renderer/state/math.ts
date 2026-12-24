import type { MarkdownIt, StateBlock } from "markdown-it"

// Finds the formulas in a reply. Models write them in every common notation ($…$, $$…$$, \(…\), \[…\], a bare
// \begin{align}, a ```math fence), so all of them are accepted; what looks like money, a shell variable or an escaped
// bracket stays text. The markup only carries the source: components/math.ts typesets it once it is in the page.

interface Span { tex: string; display: boolean; end: number }

const BLOCK_LINES = 400
const ENVIRONMENT = /^\\begin\{((?:equation|align|alignat|gather|multline|eqnarray)\*?|aligned|gathered|split|cases|[pbvBV]?matrix)\}/u
const CJK = /[\u3000-\u30ff\u3400-\u9fff\uff00-\uffef]/u

/** The first `closer` at or after `from` that no backslash escapes, or -1. */
function findClose(src: string, closer: string, from: number, max: number): number {
  for (let at = src.indexOf(closer, from); at !== -1 && at + closer.length <= max; at = src.indexOf(closer, at + 1)) {
    let slashes = 0
    while (at - slashes > from && src[at - slashes - 1] === "\\") slashes += 1
    if (slashes % 2 === 0) return at
  }
  return -1
}

/** Whether the text between two single dollars is a formula; `next` is the character after the closing one. */
function dollarFormula(tex: string, next: string): boolean {
  if (tex.trim() === "" || tex.includes("`") || /\d/u.test(next)) return false
  const command = /\\[A-Za-z]|\^/u.test(tex)
  const operator = command || /[\\_=+*/<>]/u.test(tex)
  if (CJK.test(tex) && !operator) return false
  // "$5 per seat, or 8 US$": an amount followed by words.
  if (/^\s*\d[\d.,]*[^\\^_=]*(?:[A-Za-z]{2}|[\u3400-\u9fff])/u.test(tex) && !/[\\^_=]/u.test(tex)) return false
  // "$n$th" is a formula, "$HOME/$USER" is not.
  if (/[A-Za-z]/u.test(next) && !command && !/^[A-Za-z]$/u.test(tex)) return false
  const left = /^\s/u.test(tex)
  const right = /\s$/u.test(tex)
  if (left && right) return operator || /^\s*[A-Za-z]\s*$/u.test(tex)
  return left === right || command
}

/** Whether `\[…\]` holds a formula, not a bracket Markdown escaped (`\[1\]`, `\[link\](…)`). */
const bracketFormula = (tex: string): boolean => /[\\^_=+<>]|[A-Za-z]\s*\(/u.test(tex)

function spanAt(src: string, pos: number, max: number): Span | null {
  const pair = src.slice(pos, pos + 2)
  if (pair === "$$" || pair === "\\(" || pair === "\\[") {
    const closer = pair === "$$" ? "$$" : pair === "\\(" ? "\\)" : "\\]"
    const end = findClose(src, closer, pos + 2, max)
    if (end === -1) return null
    const tex = src.slice(pos + 2, end)
    if (tex.trim() === "" || tex.includes("`")) return null
    if (pair === "\\(" && !/[A-Za-z0-9\\\u0370-\u03ff]/u.test(tex)) return null
    if (pair === "\\[" && (!bracketFormula(tex) || src[end + 2] === "(")) return null
    return { tex, display: pair !== "\\(", end: end + 2 }
  }
  if (src[pos] !== "$") return null
  const end = findClose(src, "$", pos + 1, max)
  if (end === -1) return null
  const tex = src.slice(pos + 1, end)
  return dollarFormula(tex, end + 1 < max ? src[end + 1]! : "") ? { tex, display: false, end: end + 1 } : null
}

const isPunctuation = (text: string): boolean => /^[\s.,;:!?。，；：！？、]*$/u.test(text)

interface Opening { lead: string; closer: string; rest: string; keep: string }

/** How a display formula opens on this line: at its start, or at the end of a sentence ("so we get: $$"). */
function openingOf(line: string): Opening | null {
  const environment = ENVIRONMENT.exec(line)
  if (environment !== null) return { lead: "", closer: `\\end{${environment[1]!}}`, rest: line.slice(environment[0].length), keep: environment[0] }
  const start = line.slice(0, 2)
  if (start === "$$" || start === "\\[") return { lead: "", closer: start === "$$" ? "$$" : "\\]", rest: line.slice(2), keep: "" }
  const tail = /^(.*[^\\\s])\s*(\$\$|\\\[)\s*$/u.exec(line)
  // Lists, quotes and headings are opened by their own rules first; an even number of $$ is already closed.
  if (tail === null || /^(?:[-*+>]|\d+[.)]|#{1,6})(?:\s|$)|^>/u.test(line) || line.split("`").length % 2 === 0) return null
  if (tail[2] === "$$" && line.split("$$").length % 2 === 1) return null
  return { lead: tail[1]!, closer: tail[2] === "$$" ? "$$" : "\\]", rest: "", keep: "" }
}

function blockRule(state: StateBlock, startLine: number, endLine: number, silent: boolean): boolean {
  const lineAt = (line: number): string => state.src.slice(state.bMarks[line]! + state.tShift[line]!, state.eMarks[line])
  const opening = openingOf(lineAt(startLine))
  if (opening === null) return false
  const lines: string[] = []
  let after = ""
  let line = startLine
  for (;; line += 1) {
    // Lines are read past a list item's indentation: models often leave the formula inside an item unindented.
    if (line >= endLine || line - startLine > BLOCK_LINES) return false
    const text = line === startLine ? opening.rest : lineAt(line)
    if (text.startsWith("```")) return false
    const close = findClose(text, opening.closer, 0, text.length)
    if (close === -1) { lines.push(text); continue }
    lines.push(text.slice(0, close))
    after = text.slice(close + opening.closer.length).trim()
    break
  }
  const body = lines.join("\n")
  if (body.trim() === "" || (opening.closer === "\\]" && !bracketFormula(body))) return false
  // A formula inside one line of prose belongs to its paragraph.
  if (line === startLine && !isPunctuation(after)) return false
  if (silent) return true

  const paragraph = (text: string, at: number): void => {
    state.push("paragraph_open", "p", 1).map = [at, at + 1]
    const inline = state.push("inline", "", 0)
    inline.content = text
    inline.map = [at, at + 1]
    inline.children = []
    state.push("paragraph_close", "p", -1)
  }
  if (opening.lead !== "") paragraph(opening.lead, startLine)
  const token = state.push("math_block", "", 0)
  token.block = true
  token.content = opening.keep === "" ? body.trim() : `${opening.keep}${body}${opening.closer}`
  token.map = [startLine, line + 1]
  if (!isPunctuation(after)) paragraph(after, line)
  state.line = line + 1
  return true
}

// A table row is cut at every "|", also inside $P(A|B)$. Those are swapped for a noncharacter of the same length while
// the blocks are read, and put back before anything else sees the text.
const PIPE = "\ufdd0"

function hidePipes(row: string): string {
  let out = ""
  for (let pos = 0; pos < row.length;) {
    const char = row[pos]!
    let end = pos + 1
    if (char === "`") {
      const close = row.indexOf("`", pos + 1)
      if (close !== -1) end = close + 1
    } else if (char === "$" || char === "\\") {
      const span = spanAt(row, pos, row.length)
      if (span !== null) {
        out += row.slice(pos, span.end).replace(/(?<!\\)\|/gu, PIPE)
        pos = span.end
        continue
      }
      if (char === "\\") end = pos + 2
    }
    out += row.slice(pos, end)
    pos = end
  }
  return out
}

function hideTablePipes(src: string): string {
  if (!src.includes("|") || !/[$\\]/u.test(src)) return src
  const lines = src.split("\n")
  for (let index = 1; index < lines.length; index += 1) {
    const rule = lines[index]!
    if (!rule.includes("-") || !rule.includes("|") || !/^[\s>|:-]+$/u.test(rule)) continue
    lines[index - 1] = hidePipes(lines[index - 1]!)
    for (index += 1; index < lines.length && lines[index]!.trim() !== ""; index += 1) lines[index] = hidePipes(lines[index]!)
  }
  return lines.join("\n")
}

export function mathPlugin(md: MarkdownIt): void {
  const { escapeHtml } = md.utils
  const markup = (tag: "span" | "div", tex: string, display: boolean, source: string): string =>
    `<${tag} class="math${display ? " math-display" : ""}" data-math="${escapeHtml(tex)}">${escapeHtml(source)}</${tag}>`

  md.core.ruler.before("block", "math_hide_pipes", (state) => { state.src = hideTablePipes(state.src) })
  md.core.ruler.after("block", "math_show_pipes", (state) => {
    for (const token of state.tokens) if (token.content.includes(PIPE)) token.content = token.content.replaceAll(PIPE, "|")
  })
  // Before "code", so a formula indented by four spaces is still a formula.
  md.block.ruler.before("code", "math_block", blockRule, { alt: ["paragraph", "reference", "blockquote", "list"] })
  // Before "escape", which would turn \( into a plain bracket.
  md.inline.ruler.before("escape", "math_inline", (state, silent) => {
    const span = spanAt(state.src, state.pos, state.posMax)
    if (span === null) return false
    if (!silent) {
      const token = state.push("math_inline", "", 0)
      token.content = span.tex.trim()
      token.markup = state.src.slice(state.pos, span.end)
      token.meta = { display: span.display }
    }
    state.pos = span.end
    return true
  })
  md.renderer.rules.math_inline = (tokens, index) => {
    const token = tokens[index]!
    return markup("span", token.content, (token.meta as { display: boolean }).display, token.markup)
  }
  md.renderer.rules.math_block = (tokens, index) => `${markup("div", tokens[index]!.content, true, tokens[index]!.content)}\n`
  const fence = md.renderer.rules.fence!
  md.renderer.rules.fence = (tokens, index, options, env, renderer) => {
    const token = tokens[index]!
    if (token.info.trim().toLowerCase() !== "math" || token.content.trim() === "") return fence(tokens, index, options, env, renderer)
    return `${markup("div", token.content.trim(), true, token.content)}\n`
  }
}
