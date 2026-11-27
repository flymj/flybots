// Bot accent color math: pure functions shared by every surface that paints a
// Bot's identity. The accent is the signature; the ink on it must stay readable.
import type { CSSProperties } from "react"

const DARK_INK = "#241f15"

function luminance(hex: string): number {
  const channel = (value: number): number => {
    const s = value / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  }
  const r = Number.parseInt(hex.slice(0, 2), 16)
  const g = Number.parseInt(hex.slice(2, 4), 16)
  const b = Number.parseInt(hex.slice(4, 6), 16)
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

const DARK_LUMINANCE = luminance(DARK_INK.slice(1))

/**
 * The readable ink on a Bot accent: whichever of warm-dark or white actually
 * passes better contrast. Amber and other light accents get dark text — white
 * on amber is unreadable. Unparseable accents fall back to white.
 */
export function accentInk(accent: string): string {
  const raw = accent.trim().replace(/^#/u, "")
  const hex = raw.length === 3 ? raw.split("").map(ch => ch + ch).join("") : raw
  if (!/^[0-9a-f]{6}$/iu.test(hex)) return "#ffffff"
  const lum = luminance(hex)
  const onWhite = 1.05 / (lum + 0.05)
  const onDark = (lum + 0.05) / (DARK_LUMINANCE + 0.05)
  return onDark > onWhite ? DARK_INK : "#ffffff"
}

/** The accent custom properties every Bot-tinted surface inherits. */
export const accentStyle = (accent: string): CSSProperties =>
  ({ "--bot-accent": accent, "--bot-accent-ink": accentInk(accent) } as CSSProperties)