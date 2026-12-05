// DingTalk memberships use the selected VoxLoom engine and that engine's signed-in account, including after a key refresh.
import { AgentApiError, supportsDingTalkDuties } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { DutyAction, DutyRequest, DutyResult } from "../shared/dingtalk-duties.ts"
import type { BackendRegistry } from "./backends.ts"

const needUpdate = "当前引擎不支持钉钉群值守。请更新此引擎及对应的 Flybots 版本，重新打开 Agent 详情。"

function userError(error: unknown, action: DutyAction): never {
  if (!(error instanceof AgentApiError)) throw error
  const code = ["unauthorized", "forbidden", "scope_required", "management_required"].includes(error.code) ? error.code : error.toolCode ?? error.code
  let message: string
  switch (code) {
    case "account_changed": throw error
    case "forbidden": case "scope_required": case "management_required":
      message = "当前连接没有群值守管理权限。请使用拥有管理权限的 VoxLoom 连接，打开自己的 Agent。"; break
    case "unsupported": message = needUpdate; break
    case "unauthorized": message = "引擎登录已失效。请重新连接 VoxLoom，再打开这个 Agent。"; break
    case "not_found": message = "此 Agent 或群值守已不可用。请刷新 Agent 详情，重新选择。"; break
    case "twin_dws_not_connected": case "twin_dws_authority_invalid":
      throw new AgentApiError("dws_identity_unavailable", "请在当前 Agent 对话中检查 DWS 连接并完成目标钉钉账号的授权，再刷新群列表。", error.status)
    case "twin_dws_not_ready": case "twin_contract_unavailable":
      message = "钉钉连接尚未就绪。请在当前 Agent 对话中检查此引擎的 DWS 插件、版本和连接状态，再刷新群列表。"; break
    case "twin_dws_busy": case "twin_dws_command_failed":
      message = "钉钉连接未能完成请求。请检查此引擎的 DWS 连接，刷新群列表后重试。"; break
    case "twin_configuration_committed_unrefreshed":
      message = "配置已保存，但监听器刷新失败。请检查钉钉连接并刷新群列表，再决定是否修改。"; break
    case "twin_group_limit": message = "此分身的绑定群数已达上限。请使用其他分身，或管理现有群。"; break
    case "conflict": case "revision_conflict":
      message = action.kind === "bind" ? "搜索结果可能已过期，或群值守已变更。请重新搜索并选择目标群。"
        : "引擎未接受本次修改。请刷新群列表，核对当前设置、触发名和工作环境授权后再试。"; break
    case "invalid_request": message = "引擎未接受这些群设置。请核对选项并刷新群列表后重试。"; break
    default:
      // Upstream may have applied a write before the connection dropped. Never echo raw engine diagnostics or invite a blind retry.
      message = "无法确认请求结果。请检查引擎及其钉钉连接，再刷新群列表核对结果。"
  }
  throw new AgentApiError(error.code, message, error.status)
}

export async function manageDingTalkDuty(registry: Pick<BackendRegistry, "get" | "call">, input: DutyRequest, currentOwner: () => string | null): Promise<DutyResult> {
  const { botId, ownerAccountId, agentId, action } = input
  if (registry.get(botId)?.kind !== "voxloom") throw new AgentApiError("unsupported", "请打开 VoxLoom 上自己的 Agent，再管理钉钉群值守。", 0)
  const assertOwner = () => {
    if (currentOwner() !== ownerAccountId) throw new AgentApiError("account_changed", "引擎账号已变更。请重新打开目标 Agent，刷新它的群值守。", 0)
  }
  try {
    return await registry.call(botId, async backend => {
      assertOwner()
      if (!backend.dingTalkDuties || !supportsDingTalkDuties(await backend.meta())) throw new AgentApiError("unsupported", needUpdate, 0)
      const owned = (await backend.agents()).some(agent => agent.ownerAccountId === ownerAccountId && agent.agentId === agentId && agent.kind === "local")
      if (!owned) throw new AgentApiError("forbidden", "此 Agent 不支持群值守。", 403)
      assertOwner()
      // The SDK validates and projects the response to public fields. The server verifies the management scope and ownership on every operation.
      const result = await backend.dingTalkDuties({ ownerAccountId, agentId }, action)
      assertOwner()
      return result
    })
  } catch (error) { return userError(error, action) }
}
