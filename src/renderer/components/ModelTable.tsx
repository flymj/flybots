import type { ModelChoiceView } from "../../shared/model.ts"
import { formatContextWindow, inputsLabel, reasoningLabel, reasoningTitle } from "../state/model-config.ts"
import { PagedTable } from "./PagedTable.tsx"
import { Pill } from "./SettingsKit.tsx"

export function ReasoningCell({ model }: { model: ModelChoiceView | undefined }) {
  return <td className="is-fact" title={model === undefined ? "保存后显示" : reasoningTitle(model.reasoning)}>{reasoningLabel(model?.reasoning)}</td>
}

/** Models the engine lists without saying whose they are: nothing to edit, the same facts. */
export function OtherModels({ models }: { models: readonly ModelChoiceView[] }) {
  return <PagedTable noun="模型" label="其他模型" ids={models.map((model) => model.id)} empty="还没有模型。" columns={[{ name: "模型" }, { name: "思考深度" }, { name: "上下文" }, { name: "多模态" }]}>
    {(id) => {
      const model = models.find((item) => item.id === id)!
      return <tr key={id}>
        <th scope="row" title={id}>{model.label}{model.isDefault && <Pill tone="accent">默认</Pill>}</th>
        <ReasoningCell model={model} />
        <td className="is-fact">{model.contextWindow === undefined ? "—" : formatContextWindow(model.contextWindow)}</td>
        <td className="is-fact">{model.capabilities === undefined ? "—" : inputsLabel(model.capabilities)}</td>
      </tr>
    }}
  </PagedTable>
}
