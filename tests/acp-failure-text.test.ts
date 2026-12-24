import { describe, expect, test } from "bun:test"
import { turnOutcomeText } from "../src/shared/groups.ts"
import { describeFailure } from "../src/renderer/state/failure.ts"

/** Every code VoxLoom's `src/runtime/acp-failure.ts` can end a run with. */
const CODES = ["acp_model_not_configured", "acp_login_required", "acp_agent_busy", "acp_spawn_failed", "acp_process_exited", "acp_stdin_error",
  "acp_rpc_timeout", "acp_session_missing_id", "acp_waiting_for_person", "acp_run_incomplete", "acp_model_auth", "acp_model_rate_limited",
  "acp_model_unreachable", "acp_model_rejected", "acp_failed"]

describe("a run on a coding CLI that failed", () => {
  test("every reason says what happened and what to do, with or without the engine's line", () => {
    for (const reasonCode of CODES) {
      const plain = describeFailure({ code: "failed", reasonCode }, null, "bundled")
      expect(plain.title).not.toContain("did not finish")
      expect(plain.title).toContain(reasonCode)
      expect(plain.fix).toBeTruthy()
      const line = "Aerie 使用的模型服务拒绝了认证（HTTP 401）"
      expect(describeFailure({ code: "failed", reasonCode, modelFailureLine: line }, null, "bundled")).toEqual({ title: `${line}。`, fix: plain.fix! })
    }
  })

  test("a refused key of the CLI does not send the person to this app's Models page", () => {
    const { fix } = describeFailure({ code: "failed", reasonCode: "acp_model_auth", modelFailureLine: "Aerie 使用的模型服务拒绝了认证（HTTP 401）" }, null)
    expect(fix).toContain("该 CLI 自己的 API Key")
    expect(fix).toContain("不影响它")
  })

  test("a group turn names the CLI", () => {
    expect(turnOutcomeText("Builder", "failed", "acp_model_auth")).toContain("the coding CLI it runs on failed")
  })
})
