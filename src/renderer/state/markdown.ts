import MarkdownIt from "markdown-it"

// Raw HTML in the text is escaped (`html: false`), images are not rendered (the CSP would block them anyway), and
// markdown-it's default link validation refuses javascript:, vbscript: and data: targets. The HTML it produces is
// therefore only markup of its own making, which is what makes `dangerouslySetInnerHTML` acceptable in Markdown.tsx.
const md = new MarkdownIt({ html: false, linkify: false, breaks: true, typographer: false })
md.disable("image")

export function renderMarkdown(text: string): string { return md.render(text) }
