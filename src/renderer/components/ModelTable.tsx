import { useState, type ReactNode } from "react"
import type { ModelChoiceView } from "../../shared/model.ts"
import { formatContextWindow, inputsLabel, MODELS_PER_PAGE, pageOf, reasoningLabel, reasoningTitle } from "../state/model-config.ts"
import { Icon } from "../../shared/Icon.tsx"
import { Pill } from "./SettingsKit.tsx"

/** A compact table of models, a page at a time; with more than one page it can be searched. `children` draws one row. */
export function ModelTable({ label, ids, columns, empty, foot, children }: { label: string; ids: readonly string[]; columns: ReadonlyArray<{ name: string; className?: string }>; empty: string; foot?: ReactNode; children(id: string): ReactNode }) {
  const [filter, setFilter] = useState("")
  const [wanted, setWanted] = useState(0)
  const { shown, page, pages, total } = pageOf(ids, filter, wanted)
  return (
    <div>
      {ids.length > MODELS_PER_PAGE && <input className="model-search" type="search" aria-label="查找模型" placeholder={`在 ${ids.length} 个模型里查找`} value={filter} onChange={(event) => { setFilter(event.target.value); setWanted(0) }} />}
      <table className="model-table" aria-label={label}>
        <thead><tr>{columns.map((column) => <th key={column.name} scope="col" className={column.className}>{column.name}</th>)}</tr></thead>
        <tbody>{shown.map(children)}</tbody>
      </table>
      {shown.length === 0 && <p className="settings-note">{ids.length === 0 ? empty : "没有匹配的模型。"}</p>}
      {(foot !== undefined || pages > 1) && <div className="model-table-foot">
        {foot}
        {pages > 1 && <span className="model-pager" role="group" aria-label="翻页">
          <button type="button" aria-label="上一页" disabled={page === 0} onClick={() => setWanted(page - 1)}><Icon name="chevron-left" size={14} /></button>
          <span aria-live="polite" title={`共 ${total} 个模型`}>{page + 1} / {pages}</span>
          <button type="button" aria-label="下一页" disabled={page === pages - 1} onClick={() => setWanted(page + 1)}><Icon name="chevron-right" size={14} /></button>
        </span>}
      </div>}
    </div>
  )
}

export function ReasoningCell({ model }: { model: ModelChoiceView | undefined }) {
  return <td className="is-fact" title={model === undefined ? "保存后显示" : reasoningTitle(model.reasoning)}>{reasoningLabel(model?.reasoning)}</td>
}

/** Models the engine lists without saying whose they are: nothing to edit, the same facts. */
export function OtherModels({ models }: { models: readonly ModelChoiceView[] }) {
  return <ModelTable label="其他模型" ids={models.map((model) => model.id)} empty="还没有模型。" columns={[{ name: "模型" }, { name: "思考深度" }, { name: "上下文" }, { name: "多模态" }]}>
    {(id) => {
      const model = models.find((item) => item.id === id)!
      return <tr key={id}>
        <th scope="row" title={id}>{model.label}{model.isDefault && <Pill tone="accent">默认</Pill>}</th>
        <ReasoningCell model={model} />
        <td className="is-fact">{model.contextWindow === undefined ? "—" : formatContextWindow(model.contextWindow)}</td>
        <td className="is-fact">{model.capabilities === undefined ? "—" : inputsLabel(model.capabilities)}</td>
      </tr>
    }}
  </ModelTable>
}
