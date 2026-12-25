import { useEffect, useRef, useState } from "react"
import { Icon } from "../../shared/Icon.tsx"
import { quoteOf, splitQuote, type Quote } from "../state/quote.ts"

export type OnQuote = (quote: Quote) => void

/** What the reader selected inside this message, if anything: a reply then quotes just that. */
function selectedIn(button: HTMLElement): string {
  const selection = window.getSelection()
  const message = button.closest("[data-message]")
  if (selection === null || selection.isCollapsed || message === null || selection.rangeCount === 0) return ""
  return message.contains(selection.getRangeAt(0).commonAncestorContainer) ? selection.toString() : ""
}

/** Copy and reply under one message, the same for a person's and an Agent's. The owner is an element with `data-message`. */
export function MessageActions({ name, text, onQuote }: { name: string; text: string; onQuote?: OnQuote | undefined }) {
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  if (text.trim() === "") return null
  const copy = async () => {
    let outcome: "yes" | "failed" = "yes"
    try { await navigator.clipboard.writeText(text) } catch { outcome = "failed" }
    setCopied(outcome)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(null), 1800)
  }
  return (
    <span className="message-actions" data-active={copied === null ? undefined : ""}>
      <button type="button" aria-label="复制" title="复制" onClick={() => void copy()}><Icon name={copied === "yes" ? "check" : "copy"} size={15} /></button>
      {onQuote !== undefined && <button type="button" aria-label="回复" title="回复这条消息"
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          const quote = quoteOf(name, selectedIn(event.currentTarget) || splitQuote(text).text || text)
          if (quote !== null) onQuote(quote)
        }}><Icon name="reply" size={15} /></button>}
      {copied !== null && <span role="status">{copied === "yes" ? "已复制" : "没有复制成功，请选中文字再复制。"}</span>}
    </span>
  )
}

/** A person's own words, with the message they answer drawn as a quote. */
export function UserText({ text }: { text: string }) {
  const parts = splitQuote(text)
  return <>{parts.quote !== null && <blockquote className="bubble-quote">{parts.quote}</blockquote>}{parts.text}</>
}

/** Above the composer: the message being answered, and the way to not answer it. */
export function QuoteChip({ quote, disabled, onRemove }: { quote: Quote; disabled: boolean; onRemove(): void }) {
  return (
    <div className="quote-chip" role="group" aria-label={`回复 ${quote.name}`}>
      <Icon name="reply" size={15} />
      <span><strong>{quote.name}</strong>{quote.text}</span>
      <button type="button" aria-label="取消回复" title="取消回复" disabled={disabled} onClick={onRemove}><Icon name="close" size={14} /></button>
    </div>
  )
}
