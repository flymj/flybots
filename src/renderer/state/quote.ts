// Replying to one message. The engine has no "reply to" field, so the reply carries the message it answers as a Markdown
// quote above what was typed: every Agent reads it, and any other client shows it as the text it is.
export interface Quote { name: string; text: string }

/** Enough to say which message is meant; the Agent has the whole of it in the conversation. */
export const QUOTE_LIMIT = 400

export function quoteOf(name: string, text: string): Quote | null {
  const points = [...text.replace(/\r\n?/gu, "\n").replace(/\n\s*\n/gu, "\n").trim()]
  if (points.length === 0) return null
  return { name, text: points.length > QUOTE_LIMIT ? `${points.slice(0, QUOTE_LIMIT).join("").trimEnd()}…` : points.join("") }
}

/** Quoted words address nobody: an `@name` or `@all` inside a quote must not call that Agent again. */
const silent = (text: string): string => text.replaceAll("@", "＠")

/** The message as it is sent. */
export function withQuote(quote: Quote | null, text: string): string {
  if (quote === null) return text
  const lines = silent(`${quote.name}：${quote.text}`).split("\n").map((line) => `> ${line}`).join("\n")
  return text === "" ? lines : `${lines}\n\n${text}`
}

/** A sent message back in its two parts, to draw the quote as a quote. A message that starts with no quote is all text. */
export function splitQuote(input: string): { quote: string | null; text: string } {
  const lines = input.split("\n")
  let end = 0
  while (end < lines.length && /^>( |$)/u.test(lines[end]!)) end += 1
  if (end === 0) return { quote: null, text: input }
  return { quote: lines.slice(0, end).map((line) => line.replace(/^> ?/u, "")).join("\n"), text: lines.slice(end).join("\n").replace(/^\n+/u, "") }
}
