import { THEMES, THEME_LABELS, type Theme } from "../../shared/theme.ts"

/** Settings > Appearance: the colour theme as a radio group, each choice with a small swatch (drawn by `.theme-swatch-*` in styles.css: no inline style). */
export function AppearanceSection({ theme, busy, onChoose }: { theme: Theme; busy: boolean; onChoose: (theme: Theme) => void }) {
  return (
    <section className="card form" aria-label="Appearance">
      <p className="card-title">Appearance</p>
      <div role="radiogroup" aria-label="Theme" className="theme-choices">
        {THEMES.map((choice) => (
          <label key={choice} className="toggle theme-choice">
            <input type="radio" name="theme" value={choice} checked={theme === choice} disabled={busy} onChange={() => onChoose(choice)} />
            <span className={`theme-swatch theme-swatch-${choice}`} aria-hidden="true"><i className="sw-panel" /><i className="sw-text" /><i className="sw-accent" /></span>
            <span>{THEME_LABELS[choice]}</span>
          </label>
        ))}
      </div>
      <p className="muted">Applies at once to every open Flybots window. “Match system” follows your system's light or dark setting.</p>
    </section>
  )
}
