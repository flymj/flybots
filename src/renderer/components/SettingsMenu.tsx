import { useEffect, useRef } from "react"
import { Icon } from "../../shared/Icon.tsx"
import type { View } from "../state/app-state.ts"
import { settingsMenu, type navigationPages, type SettingsTab } from "../state/navigation.ts"

/** The left column while settings are open: every settings page by name, and the way back. The page itself is on the right. */
export function SettingsMenu({ pages, view, tab, updateAvailable, onPick, onBack }: {
  pages: ReturnType<typeof navigationPages>
  view: View | "settings"
  tab: SettingsTab
  updateAvailable: boolean
  onPick(view: View | "settings", tab?: SettingsTab): void
  onBack(): void
}) {
  const menu = useRef<HTMLElement>(null)
  const back = useRef(onBack)
  back.current = onBack
  useEffect(() => { menu.current?.querySelector<HTMLButtonElement>("[aria-current]")?.focus({ preventScroll: true }) }, [])
  useEffect(() => {
    const leave = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || event.keyCode === 229) return
      // Escape in a field belongs to the field: leaving would drop what was typed there.
      if (event.target instanceof Element && event.target.closest("input:not([type=radio], [type=checkbox]), textarea, select")) return
      if (document.querySelector('dialog[open], [role="dialog"]:not([hidden])')) return
      back.current()
    }
    document.addEventListener("keydown", leave)
    return () => document.removeEventListener("keydown", leave)
  }, [])
  return <nav className="settings-menu" aria-label="设置" ref={menu}>
    <button type="button" className="row settings-back" onClick={onBack}><Icon name="arrow-left" size={17} />返回</button>
    <h2>设置</h2>
    {settingsMenu(pages).map(({ group, pages: items }) => <section key={group} aria-label={group}>
      <h3>{group}</h3>
      {items.map((page) => <button key={page.label} type="button" className="row"
        aria-current={page.view === view && (page.tab === undefined || page.tab === tab) ? "page" : undefined}
        onClick={() => onPick(page.view, page.tab)}>
        <Icon name={page.icon} size={17} />{page.label}
        {page.tab === "general" && updateAvailable && <span className="badge" aria-label="有新版本">新</span>}
      </button>)}
    </section>)}
  </nav>
}
