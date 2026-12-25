import { THEMES, THEME_LABELS, type Theme } from "../../shared/theme.ts"
import { SettingsGroup } from "./SettingsKit.tsx"

/** Settings > Appearance: the colour theme as a list to pick from, each choice with a small swatch (drawn by `.theme-swatch-*` in styles.css: no inline style). */
export function AppearanceSection({ theme, busy, onChoose }: { theme: Theme; busy: boolean; onChoose: (theme: Theme) => void }) {
  return (
    <SettingsGroup title="外观">
      <div role="radiogroup" aria-label="主题" className="settings-choices">
        {THEMES.map((choice) => (
          <label key={choice} className="settings-choice">
            <input type="radio" name="theme" value={choice} checked={theme === choice} disabled={busy} onChange={() => onChoose(choice)} />
            <span className={`theme-swatch theme-swatch-${choice}`} aria-hidden="true"><i className="sw-panel" /><i className="sw-text" /><i className="sw-accent" /></span>
            <span>{THEME_LABELS[choice]}</span>
          </label>
        ))}
      </div>
    </SettingsGroup>
  )
}
