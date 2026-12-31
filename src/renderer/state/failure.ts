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
  continueLabel?: string
}

const STORAGE_ERROR_RE = /\b(SQLITE_[A-Z0-9_]+|EACCES|EPERM|EROFS|ENOSPC|EINVAL|EOPNOTSUPP|workspace_binding_invalid|workspace_binding_conflict)\b/

function describeModelFailure(failure: Failure): FailureDescription | null {
  const rawLine = failure.modelFailureLine?.trim()
  const line = rawLine ? rawLine.slice(0, 200) : undefined
  const detail = line === undefined ? "" : `（${line}）`
  const combined = `${failure.reasonCode ?? ""} ${line ?? ""}`

  if (/\bHTTP 401\b|\b(authentication_error|invalid_api_key|auth_failed|unauthorized)\b/i.test(combined)) {
    return {
      title: `访问模型失败：API Key 无效或认证未通过${detail}。`,
      fix: "请打开 设置 → 模型 检查该模型提供商的 API Key 是否正确、未过期，保存后重试。",
    }
  }
  if (/\bHTTP 403\b|\b(permission_error|forbidden)\b/i.test(combined)) {
    return {
      title: `访问模型失败：当前账号或 API Key 无权访问该模型${detail}。`,
      fix: "请检查该 API Key 对所选模型的权限或套餐配额，或在 设置 → 模型 中切换其他可用模型。",
    }
  }
  if (/\bHTTP 404\b|\b(not_found_error|model_not_found)\b/i.test(combined)) {
    return {
      title: `访问模型失败：模型 ID 或接口地址（Base URL）不存在${detail}。`,
      fix: "请打开 设置 → 模型 核对提供商的 Base URL 路径与模型名称是否拼写正确。",
    }
  }
  if (/\bHTTP 413\b|\bcontext_length_exceeded\b/i.test(combined)) {
    return {
      title: `访问模型失败：请求或上下文长度超出模型上限${detail}。`,
      fix: "请新建对话减少历史上下文，或在 设置 → 模型 中核对该模型的上下文窗口设置。",
    }
  }
  if (/\bHTTP 429\b|\b(rate_limit_error|rate_limited|insufficient_quota)\b/i.test(combined)) {
    return {
      title: `访问模型失败：触发请求限流或余额/额度不足${detail}。`,
      fix: "已保留本轮已完成进度，可稍候点击下方“稍后重试”接着处理；如反复出现，请检查模型服务商余额与配额，或在 设置 → 模型 中切换其他模型。",
      resumable: true,
      continueLabel: "稍后重试",
    }
  }
  if (/\bHTTP (400|422)\b|\binvalid_request_error\b/i.test(combined)) {
    return {
      title: `访问模型失败：模型服务拒绝了请求参数${detail}。`,
      fix: "请检查 设置 → 模型 中的 API 协议格式（OpenAI / Responses / Anthropic）和模型名称是否与服务商匹配。",
    }
  }
  if (/\bHTTP (500|502|503|504|529)\b|\b(overloaded_error|internal_server_error|server_error)\b/i.test(combined)) {
    return {
      title: `访问模型失败：上游模型服务暂时异常或过载${detail}。`,
      fix: "已保留本轮已完成进度，上游模型服务暂时不可用，可点击下方“继续重试”接着处理，或在 设置 → 模型 中切换其他模型。",
      resumable: true,
      continueLabel: "继续重试",
    }
  }
  if (/空闲超时|等待模型响应超时|\b(ETIMEDOUT|provider_timeout|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|TimeoutError)\b/i.test(combined)) {
    return {
      title: `访问模型超时：模型服务长时间未响应${detail}。`,
      fix: "已保留本轮已完成进度，可点击下方“继续重试”接着处理；如反复超时，请检查网络连通性或代理设置（设置 → 分享与网络）。",
      resumable: true,
      continueLabel: "继续重试",
    }
  }
  if (/\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|EPIPE|UND_ERR_SOCKET|CERT_[A-Z0-9_]+|ERR_TLS_[A-Z0-9_]+|DEPTH_ZERO_SELF_SIGNED_CERT|UNABLE_TO_VERIFY_LEAF_SIGNATURE)\b/i.test(combined)) {
    const transient = /\b(ECONNRESET|EPIPE|UND_ERR_SOCKET|EAI_AGAIN)\b/i.test(combined)
    return {
      title: `无法连接到模型服务${detail}。`,
      fix: transient
        ? "已保留本轮已完成进度，可点击下方“继续重试”接着处理；如反复出现，请检查 设置 → 模型 中的 Base URL 以及网络/代理设置（设置 → 分享与网络）。"
        : "请检查 设置 → 模型 中的 Base URL 是否可达，以及网络、TLS 证书或代理设置（设置 → 分享与网络）。",
      ...(transient ? { resumable: true as const, continueLabel: "继续重试" } : {}),
    }
  }
  if (line !== undefined) {
    return {
      title: `访问模型失败：${line}。`,
      fix: "请检查 设置 → 模型 中的 API Key、Base URL 与模型配置，或切换其他模型后重试。",
    }
  }
  if (failure.reasonCode === "model_error" || failure.reasonCode === "provider_error" || failure.reasonCode === "provider_http_error") {
    return {
      title: `访问模型失败（${failure.reasonCode}）。`,
      fix: "请检查 设置 → 模型 中的 API Key、Base URL 与模型名称，或切换其他模型后重试。",
    }
  }
  return null
}

const ACP_HOST = "运行这个 Agent 的电脑（引擎在远端主机时就是那台主机）"

const ACP_FAILURES: Readonly<Record<string, FailureDescription>> = {
  acp_model_not_configured: { title: "编程 CLI 没有可用的模型，任务没有开始", fix: `请在${ACP_HOST}上为该 CLI 配置模型；Aerie 可在终端运行 aerie connect。每台电脑的配置是分开的。` },
  acp_login_required: { title: "编程 CLI 没有登录，任务没有开始", fix: `请在${ACP_HOST}上打开该 CLI 登录一次，然后重新发送。` },
  acp_agent_busy: { title: "编程 CLI 正在启动或收尾，任务没有开始", fix: "请稍候重新发送。" },
  acp_spawn_failed: { title: "编程 CLI 无法启动，任务没有开始", fix: `请检查该 CLI 在${ACP_HOST}上能否在终端里正常运行。` },
  acp_process_exited: { title: "编程 CLI 意外退出", fix: "部分步骤可能已经生效，请先核对结果再重新发送；若反复出现，请更新该 CLI。" },
  acp_stdin_error: { title: "编程 CLI 意外退出", fix: "部分步骤可能已经生效，请先核对结果再重新发送；若反复出现，请更新该 CLI。" },
  acp_rpc_timeout: { title: "编程 CLI 启动后没有在时限内响应，任务没有开始", fix: "请稍候重新发送；若反复出现，请检查那台电脑的负载，或在终端里运行该 CLI 看它卡在哪里。" },
  acp_session_missing_id: { title: "编程 CLI 没有返回会话，可能与当前版本不兼容", fix: "请更新该 CLI 后重试。" },
  acp_waiting_for_person: { title: "编程 CLI 停在了一个这里无法处理的确认上", fix: "请在该 CLI 里打开这个会话处理，或重新发送并换一种做法。" },
  acp_run_incomplete: { title: "编程 CLI 只完成了部分工作就停止了", fix: "请核对已完成的部分，再回复“继续”；更新 Aerie 后会保留已写出的内容。" },
  acp_model_auth: { title: "编程 CLI 使用的模型服务拒绝了认证", fix: `请在${ACP_HOST}上检查该 CLI 自己的 API Key 或登录状态；这里的 设置 → 模型 不影响它。` },
  acp_model_rate_limited: { title: "编程 CLI 使用的模型服务触发了限流", fix: "请稍候重新发送，或在该 CLI 里换一个模型。" },
  acp_model_unreachable: { title: "编程 CLI 使用的模型服务暂时不可用", fix: "请稍候重新发送，或检查那台电脑的网络和代理，也可以在该 CLI 里换一个模型。" },
  acp_model_rejected: { title: "编程 CLI 使用的模型服务拒绝了请求", fix: "请在该 CLI 里检查所选模型是否存在、是否支持工具调用。" },
  acp_failed: { title: "编程 CLI（ACP）报告了错误", fix: `请在${ACP_HOST}的终端里用该 CLI 试同一个问题查看原因：常见的是没有配置模型、API Key 失效或所选模型不可用。` },
}

/** A local coding CLI (Aerie, Qoder CLI, OpenCode, Codex) has its own models and keys: advice about this app's Models page would mislead. */
function describeAcpFailure(failure: Failure): FailureDescription | null {
  const code = failure.reasonCode ?? ""
  if (!Object.hasOwn(ACP_FAILURES, code)) return null
  const known = ACP_FAILURES[code]!
  const line = failure.modelFailureLine?.trim().slice(0, 200)
  return { ...known, title: `${line ? line : `${known.title}（${code}）`}。` }
}

export function describeFailure(failure: Failure, dataDir: string | null, engine: EngineKind = "system"): FailureDescription {
  if (failure.reasonCode === "workspace_busy" ||
      (failure.reasonCode === "executor_run_failed" && /\bworkspace_busy\b/.test(failure.modelFailureLine ?? ""))) {
    return { title: "工作区正被另一个运行占用。", fix: "请等占用工作区的运行结束后重试。" }
  }
  const acpFailure = describeAcpFailure(failure)
  if (acpFailure !== null) return acpFailure
  switch (failure.reasonCode) {
    case "permission_denied":
      return { title: "权限不足，Agent 无法执行此操作。", fix: "请改用已授权的操作。" }
    case "run_outcome_unknown":
      return { title: "The outcome of this earlier run is unavailable." }
    case "personal_model_unavailable":
      // A terminal command would run whatever `voxloom` is on PATH; for an engine this app runs, the model is added in the app.
      if (engine !== "system") return { title: "This Agent has no usable model yet.", fix: "Add a model provider (设置 → 模型), then send again. If this Agent uses a coding CLI such as Aerie, install that CLI on the computer that runs it." }
      return { title: "This Agent has no usable model yet.", fix: `Add one with:\n${modelFixCommand(dataDir)}\nthen restart VoxLoom (quit and reopen this app).` }
    case "executor_unavailable":
    case "personal_executor_unavailable":
      return { title: "VoxLoom's executor is not connected.", fix: "Wait a moment and send again; if it persists, restart this app." }
    case "executor_disconnected":
      return {
        title: "执行服务在运行过程中断开连接（executor_disconnected）。",
        fix: "可能正在切换模型配置或执行服务重启，请稍候重新发送；若反复出现，请重启应用。",
      }
    case "executor_run_failed": {
      const detail = failure.modelFailureLine?.trim()
      if (detail) {
        const storageIssue = STORAGE_ERROR_RE.test(detail)
        return {
          title: `执行服务运行失败：${detail.slice(0, 200)}。`,
          fix: storageIssue
            ? "请检查数据目录所在磁盘的读写权限、剩余空间或共享盘挂载状态后重试；如问题持续，请重启应用。"
            : "请稍候重新发送；如刚修改模型配置或数据目录，请检查 设置 → 模型 配置，必要时重启应用。",
        }
      }
      return {
        title: "执行服务运行失败（executor_run_failed）。",
        fix: "请稍候重新发送；如数据目录位于共享盘或刚修改模型配置，请检查目录权限与 设置 → 模型 配置，必要时重启应用。",
      }
    }
    // The executor has not read the new model configuration yet and its running work has not finished: nothing started, nothing is lost.
    case MODEL_PENDING_CODE:
      return { title: MODEL_PENDING_TEXT, fix: MODEL_PENDING_FIX }
    case "model_refusal":
      return {
        title: "The model refused this request (the provider's safety review blocked it).",
        fix: "Rephrase the message or leave out sensitive details and send again. If it keeps happening, choose another model (设置 → 模型).",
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
    case "provider_timeout":
    case "provider_transport_error":
    case "provider_stream_failed": {
      const modelFailure = describeModelFailure(failure)
      if (modelFailure !== null && modelFailure.resumable === true) return modelFailure
      const label = failure.reasonCode === "provider_timeout"
        ? "等待模型响应超时"
        : failure.reasonCode === "provider_transport_error"
          ? "模型网络连接中断"
          : "模型输出流中断"
      const rawLine = failure.modelFailureLine?.trim()
      const detail = rawLine ? `（${rawLine.slice(0, 200)}）` : ""
      return {
        title: `${label}${detail}。`,
        fix: "已保留本轮已完成进度，可点击下方“继续重试”接着处理；如反复出现，请检查网络连通性或代理设置（设置 → 分享与网络）。",
        resumable: true,
        continueLabel: "继续重试",
      }
    }
    default: break
  }
  const modelFailure = describeModelFailure(failure)
  if (modelFailure !== null) return modelFailure
  const why = failure.reasonCode ?? (failure.code === "partial" ? "only a partial result came back" : failure.code === "stream_lost" ? "the event stream was lost" : failure.code === "not_started" ? "the run did not start" : failure.code)
  return { title: `The run did not finish: ${why}.` }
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

const RETRYABLE_MODEL_FAILURE_RE = /空闲超时|等待模型响应超时|\b(ETIMEDOUT|provider_timeout|provider_transport_error|provider_stream_failed|UND_ERR_CONNECT_TIMEOUT|UND_ERR_HEADERS_TIMEOUT|TimeoutError|HTTP (?:429|500|502|503|504|529)|overloaded_error|internal_server_error|server_error|rate_limit_error|rate_limited|ECONNRESET|EPIPE|UND_ERR_SOCKET|EAI_AGAIN)\b/i

/** Builds a clear continuation prompt referencing the saved partial draft when present. */
export function continuePromptForTurn(turn: Turn): string {
  const saved = savedDraftPathOfTurn(turn)
  if (saved !== null) {
    return `请读取工作区已保存的草稿 \`${saved}\`，基于其中内容继续核实并补完剩余未确认项，完成后给出完整结论。`
  }
  const combined = `${turn.failure?.reasonCode ?? ""} ${turn.failure?.modelFailureLine ?? ""}`
  if (RETRYABLE_MODEL_FAILURE_RE.test(combined)) {
    return "上一轮等待模型响应超时或连接中断。请直接基于前面已经读取和执行的结果继续完成剩余任务，不要重复已完成的读取步骤。"
  }
  return "请基于上一轮已完成的草稿和未确认项，继续核实并补完剩余部分。"
}
