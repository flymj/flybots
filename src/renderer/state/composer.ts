// Composer keyboard rule, separated so it can be tested: Enter sends, Shift+Enter inserts a newline, and nothing is sent
// while an input method (IME) is composing: the Enter that confirms a candidate must not submit the message. Browsers
// report that with `isComposing`, and some report keyCode 229 for the keydown that ends a composition.
export interface KeyInfo { key: string; shiftKey: boolean; isComposing: boolean; keyCode?: number; altKey?: boolean; ctrlKey?: boolean; metaKey?: boolean }

export function shouldSend(event: KeyInfo, text: string, enabled: boolean, hasFiles = false): boolean {
  if (!enabled || event.key !== "Enter" || event.shiftKey) return false
  if (event.isComposing || event.keyCode === 229) return false
  return hasFiles || text.trim() !== ""
}
