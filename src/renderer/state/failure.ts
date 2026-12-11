// Plain-words explanations of why a run did not finish, each with what the user can do.
import type { Failure, Turn } from "./chat.ts"
import type { EngineKind } from "../../shared/engine-words.ts"
import { MODEL_PENDING_CODE, MODEL_PENDING_FIX, MODEL_PENDING_TEXT } from "./models-loading.ts"

const SAVED_PARTIAL_PATH_RE = /\.voxloom\/saved-outputs\/[A-Za-z0-9._-]+\.md/

/** The model fix command, in the wording `voxloom up` itself prints. */
export function modelFixCommand(dataDir: string | null): string {
  return `voxloom ${dataDir === null ? "" : `--data-dir "${dataDir}" `}provisions add-provider --provider ID --label TEXT --base-url URL --api-key KEY --models ID,ID`
}

export interface FailureDescription {
  title: string
  fix?: string
  resumable?: true
}

export function describeFailure(failure: Failure, dataDir: string | null, engine: EngineKind = "system"): FailureDescription {
  switch (failure.reasonCode) {
    case "run_outcome_unknown":
      return { title: "The outcome of this earlier run is unavailable." }
    case "personal_model_unavailable":
      // A terminal command would run whatever `voxloom` is on PATH; for an engine this app runs, the model is added in the app.
      if (engine !== "system") return { title: "This Agent has no usable model yet.", fix: "Add a model provider under Models (⋯ → Models), then send again." }
      return { title: "This Agent has no usable model yet.", fix: `Add one with:\n${modelFixCommand(dataDir)}\nthen restart VoxLoom (quit and reopen this app).` }
    case "executor_unavailable":
    case "personal_executor_unavailable":
      return { title: "VoxLoom's executor is not connected.", fix: "Wait a moment and send again; if it persists, restart this app." }
    // The executor has not read the new model configuration yet and its running work has not finished: nothing started, nothing is lost.
    case MODEL_PENDING_CODE:
      return { title: MODEL_PENDING_TEXT, fix: MODEL_PENDING_FIX }
    case "model_refusal":
      return {
        title: "The model refused this request (the provider's safety review blocked it).",
        fix: "Rephrase the message or leave out sensitive details and send again. If it keeps happening, choose another model under Models (⋯ → Models).",
      }
    case "termination_goal_unconfirmed":
      return {
        title: "本轮在终审前仍有部分结论未完成核实，已保存当前草稿与摘要并提前收尾。",
        fix: "可查看上方保留的摘要或工作区草稿文件，点击“继续补完”或回复“继续”让 Agent 核实剩余项。",
        resumable: true,
      }
    case "forced_final_synthesis_missing_evidence":
      return {
        title: "本轮已收尾，但仍缺少完成任务所需的验证证据，已保留当前草稿。",
        fix: "可补充所需证据，或点击“继续补完”让 Agent 继续核实。",
        resumable: true,
      }
    case "run_work_budget_exhausted":
      return {
        title: "本轮已达到排查预算上限，任务尚未全部完成，已保留阶段性结果。",
        fix: "可点击“继续补完”，或拆分目标分步继续。",
        resumable: true,
      }
    case "no_effective_progress":
      return {
        title: "连续排查没有获得新的有效证据，已结束本轮并保留已有结果。",
        fix: "可补充线索或缩小范围后继续。",
        resumable: true,
      }
    case "completion_repair_budget_exhausted":
    case "repeated_completion_rejection":
      return {
        title: "本轮多次未通过完成度校验，已提前收尾并保留当前草稿。",
        fix: "可查看上方草稿摘要并点击“继续补完”，或补充明确要求后继续。",
        resumable: true,
      }
    case "runtime_partial":
      return {
        title: "本轮只完成了部分内容就提前结束了。",
        fix: "可点击“继续补完”或回复“继续”接着处理。",
        resumable: true,
      }
    default: break
  }
  const why = failure.reasonCode ?? (failure.code === "partial" ? "only a partial result came back" : failure.code === "stream_lost" ? "the event stream was lost" : failure.code === "not_started" ? "the run did not start" : failure.code)
  return { title: `The run did not finish: ${why}${failure.modelFailureLine === undefined ? "" : ` (${failure.modelFailureLine.slice(0, 200)})`}.` }
}

/** Finds any saved partial draft path embedded in a turn's preserved summary or result text. */
export function savedDraftPathOfTurn(turn: Turn): string | null {
  const candidates = [
    ...(turn.run?.resultText ? [turn.run.resultText] : []),
    ...turn.answer.commits.map((block) => block.text),
  ]
  for (const text of candidates) {
    const match = SAVED_PARTIAL_PATH_RE.exec(text)
    if (match !== null) return match[0]
  }
  return null
}

/** Builds a clear continuation prompt referencing the saved partial draft when present. */
export function continuePromptForTurn(turn: Turn): string {
  const saved = savedDraftPathOfTurn(turn)
  if (saved !== null) {
    return `请读取工作区已保存的草稿 \`${saved}\`，基于其中内容继续核实并补完剩余未确认项，完成后给出完整结论。`
  }
  return "请基于上一轮已完成的草稿和未确认项，继续核实并补完剩余部分。"
}
