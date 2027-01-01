import { createContext, useContext, useEffect, useRef, useState } from "react"
import { Icon } from "../shared/Icon.tsx"

export type CopyText = (text: string) => Promise<void>

export const MessageCopy = createContext<CopyText | null>(null)

export const copyThroughBrowser: CopyText = async (text) => { await navigator.clipboard.writeText(text) }

export function MessageCopyButton({ text, label = "Copy message" }: { text: string; label?: string }) {
  const copy = useContext(MessageCopy) ?? copyThroughBrowser
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  if (text.trim() === "") return null
  const press = async () => {
    let outcome: "yes" | "failed" = "yes"
    try { await copy(text) } catch { outcome = "failed" }
    setCopied(outcome)
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setCopied(null), 1800)
  }
  return (
    <span className="qca-copy" data-active={copied === null ? undefined : ""}>
      <button type="button" aria-label={label} title={label} onClick={() => void press()}>
        <Icon name={copied === "yes" ? "check" : "copy"} size={14} />
      </button>
      {copied !== null && <span role="status">{copied === "yes" ? "Copied" : "Copy failed"}</span>}
    </span>
  )
}