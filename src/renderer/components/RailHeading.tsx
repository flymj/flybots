import { useState, type ReactNode } from "react"
import { Icon } from "../../shared/Icon.tsx"
import { isCollapsed, readRailCollapsed, writeRailSection, type RailSection } from "../state/rail-collapsed.ts"

/** The folded state of one rail section: read once from storage, flipped in memory and saved best-effort. */
export function useRailFold(section: RailSection): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState(() => isCollapsed(readRailCollapsed(), section))
  return [collapsed, () => { const next = !collapsed; setCollapsed(next); writeRailSection(section, next) }]
}

/**
 * The heading of a rail section: its name is the button that folds the list (chevron, aria-expanded). While folded it shows how many rows are
 * hidden and `hint` (an unread indicator); `children` are the section's own buttons (+, Import), which keep working folded.
 */
export function RailHeading({ label, listId, collapsed, onToggle, count, hint, children }: {
  label: string; listId: string; collapsed: boolean; onToggle(): void; count: number; hint?: ReactNode; children?: ReactNode
}) {
  return (
    <div className="rail-heading">
      <span className="rail-title">
      <button type="button" className="rail-fold" aria-expanded={!collapsed} aria-controls={listId} title={collapsed ? `Show ${label}` : `Hide ${label}`} onClick={onToggle}>
        <span className="rail-chevron" aria-hidden="true"><Icon name={collapsed ? "chevron-right" : "chevron-down"} size={14} /></span>
        <span>{label}</span>
        {collapsed && <span className="muted rail-count">{count}</span>}
      </button>
      {collapsed && hint}
      </span>
      {children}
    </div>
  )
}
