import type { KeySource } from "../hooks/use-key-source.ts"

/** Which key a new picture or voice provider uses: one that is already there, or a new one. */
export function KeySourceField({ state, disabled }: { state: KeySource; disabled: boolean }) {
  const plan = state.codingPlan ? "编程套餐（Coding Plan）的密钥只能用于编程模型，所以不在这里。" : ""
  if (state.sources === null || state.sources.length === 0) return plan === "" ? null : <p className="muted">{plan}</p>
  return <label className="field"><span>密钥</span>
    <select value={state.source?.providerId ?? ""} disabled={disabled} onChange={(event) => state.pick(event.target.value === "" ? null : event.target.value)}>
      {state.sources.map((p) => <option key={p.providerId} value={p.providerId}>用“{p.label}”的密钥</option>)}
      <option value="">另外输入一个密钥</option>
    </select>
    <span className="muted field-hint">{state.source === null ? "" : "不用再输入。以后给它更换密钥，这里会一起更新。"}{plan}</span>
  </label>
}
