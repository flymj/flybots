import { useState, type ReactNode } from "react"
import { Icon } from "../../shared/Icon.tsx"
import { pageOf, ROWS_PER_PAGE } from "../state/paging.ts"

interface Props {
  label: string
  /** What the rows are, as in “在 23 个模型里查找”. */
  noun: string
  ids: readonly string[]
  columns: ReadonlyArray<{ name: string; className?: string }>
  empty: string
  foot?: ReactNode
  /** The words a row is found by; its id when absent. */
  textOf?: (id: string) => string
  /** Draws one row. */
  children(id: string): ReactNode
}

/** A compact table, a page at a time; with more than one page it can be searched. */
export function PagedTable({ label, noun, ids, columns, empty, foot, textOf, children }: Props) {
  const [filter, setFilter] = useState("")
  const [wanted, setWanted] = useState(0)
  const { shown, page, pages, total } = pageOf(ids, filter, wanted, textOf)
  return (
    <div>
      {ids.length > ROWS_PER_PAGE && <input className="settings-search" type="search" aria-label={`查找${noun}`} placeholder={`在 ${ids.length} 个${noun}里查找`} value={filter} onChange={(event) => { setFilter(event.target.value); setWanted(0) }} />}
      {ids.length > 0 && <table className="settings-table" aria-label={label}>
        <thead><tr>{columns.map((column) => <th key={column.name} scope="col" className={column.className}>{column.name}</th>)}</tr></thead>
        <tbody>{shown.map(children)}</tbody>
      </table>}
      {shown.length === 0 && <p className="settings-note">{ids.length === 0 ? empty : `没有匹配的${noun}。`}</p>}
      {(foot !== undefined || pages > 1) && <div className="settings-table-foot">
        {foot}
        {pages > 1 && <span className="settings-pager" role="group" aria-label="翻页">
          <button type="button" aria-label="上一页" disabled={page === 0} onClick={() => setWanted(page - 1)}><Icon name="chevron-left" size={14} /></button>
          <span aria-live="polite" title={`共 ${total} 个${noun}`}>{page + 1} / {pages}</span>
          <button type="button" aria-label="下一页" disabled={page === pages - 1} onClick={() => setWanted(page + 1)}><Icon name="chevron-right" size={14} /></button>
        </span>}
      </div>}
    </div>
  )
}
