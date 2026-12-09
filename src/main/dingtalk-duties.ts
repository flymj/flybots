// DingTalk memberships use the selected VoxLoom engine and that engine's signed-in account, including after a key refresh.
import { AgentApiError, supportsDingTalkDuties, supportsDingTalkDutyOrganizations, supportsDingTalkDutyProfiles } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { DutyAction, DutyRequest, DutyResult } from "../shared/dingtalk-duties.ts"
import type { BackendRegistry } from "./backends.ts"

const needUpdate = "当前引擎不支持钉钉群值守。请更新此引擎及对应的 Flybots 版本，重新打开 Agent 详情。"

function userError(error: unknown, action: DutyAction): never {
  if (!(error instanceof AgentApiError)) throw error
  const code = ["unauthorized", "forbidden", "scope_required", "management_required"].includes(error.code) ? error.code : error.toolCode ?? error.code
  let message: string
  switch (code) {
    case "account_changed": throw new AgentApiError("account_changed", "引擎账号已变更。请重新打开目标 Agent 并刷新。", error.status)
    case "duty_profiles_unsupported": throw new AgentApiError("duty_profiles_unsupported", "请更新此 VoxLoom 引擎以便按钉钉组织设置值守。未创建分身。", 0)
    case "duty_profile_catalog_invalid": throw new AgentApiError("duty_profile_catalog_invalid", "引擎未返回钉钉组织列表。请更新引擎后刷新。", 0)
    case "forbidden": case "scope_required": case "management_required":
      message = "当前连接没有群值守管理权限。请使用拥有管理权限的 VoxLoom 连接，打开自己的 Agent。"; break
    case "unsupported": message = needUpdate; break
    case "unauthorized": message = "引擎登录已失效。请重新连接 VoxLoom，再打开这个 Agent。"; break
    case "not_found": message = "此 Agent 或群值守已不可用。请刷新 Agent 详情，重新选择。"; break
    case "twin_native_owner_notify_unavailable":
      message = "此本机钉钉身份暂不支持确认私聊送达，设置未保存。可选「只观察」，或将「监测命中后」改为「在群里回应」并设置发送前审批。"; break
    case "twin_native_dws_profiles_unavailable":
      throw new AgentApiError("dws_organization_discovery_failed", "无法读取 DWS 组织列表。请打开「DWS 诊断与登录」，检查当前引擎的 DWS 状态。若使用 VoxLoom 托管连接，可在「个人资源 → 工作帐号 → 钉钉 DWS」检查。", error.status)
    case "twin_dws_not_connected": case "twin_dws_authority_invalid":
      throw new AgentApiError("dws_identity_unavailable", "当前无法验证所选组织。请打开「DWS 诊断与登录」检查该组织，再刷新选择。若使用托管连接，请检查「个人资源 → 工作帐号 → 钉钉 DWS」。", error.status)
    case "twin_dws_not_ready": case "twin_contract_unavailable":
      message = action.kind === "search" ? "当前引擎的 DWS 群搜索尚未就绪。请在该引擎检查 DWS 插件版本和组织授权，再重新搜索。":"钉钉连接尚未就绪。请检查此引擎的 DWS 插件、版本和连接状态，再刷新群列表。"; break
    case "twin_dws_search_auth_rejected":
      message = "钉钉服务拒绝了所选组织的群搜索授权。临时授权码可能已失效。请在运行此 Agent 的机器上检查该组织的 DWS 登录状态，然后重试。"; break
    case "twin_dws_search_network_unavailable":
      message = "所选组织的群搜索未能连接钉钉服务。请检查运行此 Agent 的机器的网络，再重新搜索。"; break
    case "twin_dws_busy": case "twin_dws_command_failed":
      message = action.kind === "search" ? "钉钉本次群搜索失败。请检查此引擎的 DWS 连接和所选组织的群搜索权限，再重新搜索。":"钉钉连接未能完成请求。请检查此引擎的 DWS 连接，刷新群列表后重试。"; break
    case "twin_configuration_committed_unrefreshed":
      message = "配置已保存，但监听器刷新失败。请检查钉钉连接并刷新群列表，再决定是否修改。"; break
    case "twin_group_limit": message = "此分身的绑定群数已达上限。请使用其他分身，或管理现有群。"; break
    case "conflict": case "revision_conflict":
      if (action.kind === "list") throw new AgentApiError("dws_profile_catalog_changed", "读取期间钉钉组织或值守配置已变化，请刷新群列表重新核对。", error.status)
      message = action.kind === "create" ? "所选钉钉组织的记录已变化。请刷新组织列表并重新选择。"
        : action.kind === "bind" ? "搜索结果可能已过期，或群值守已变更。请重新搜索并选择目标群。"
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
      const meta = await backend.meta()
      if (!backend.dingTalkDuties || !supportsDingTalkDuties(meta)) throw new AgentApiError("unsupported", needUpdate, 0)
      if (action.kind === "create" && action.profileId !== undefined && !supportsDingTalkDutyOrganizations(meta)) throw new AgentApiError("duty_profiles_unsupported", "请更新此 VoxLoom 引擎以便按钉钉组织设置值守。未创建分身。", 0)
      const owned = (await backend.agents()).some(agent => agent.ownerAccountId === ownerAccountId && agent.agentId === agentId && agent.kind === "local")
      if (!owned) throw new AgentApiError("forbidden", "此 Agent 不支持群值守。", 403)
      assertOwner()
      // The SDK validates and projects the response to public fields. The server verifies the management scope and ownership on every operation.
      const recovery = (meta.capabilities as Record<string, unknown> | undefined)?.dingTalkDutyRecovery === true
      if (!recovery && (action.kind === "diagnose" || action.kind === "login" || action.kind === "loginStatus" || action.kind === "cancelLogin")) {
        throw new AgentApiError("dws_recovery_unsupported", "当前 VoxLoom 不支持应用内 DWS 诊断与登录，请更新此引擎。", 0)
      }
      const result = await backend.dingTalkDuties({ ownerAccountId, agentId }, !recovery && action.kind === "list" ? {kind:"list"} : action)
      assertOwner()
      if (result.kind === "list") {
        if (!result.profiles && (supportsDingTalkDutyOrganizations(meta) || supportsDingTalkDutyProfiles(meta))) throw new AgentApiError("duty_profile_catalog_invalid", "引擎未返回钉钉组织列表。请更新引擎后刷新。", 0)
        if (supportsDingTalkDutyOrganizations(meta) && result.profiles) {
          return { kind: "list", twins: result.twins, organizationDirectory: "native", profiles: result.profiles.map(({id,label}) => ({id,label})),
            ...(result.organizationCatalogIncomplete ? {organizationCatalogIncomplete:true} : {}),
            ...(result.unavailableOrganizations?.length ? {unavailableOrganizations:result.unavailableOrganizations.map(({label,reason}) => ({label,reason}))} : {}) }
        }
        // Older profile labels can contain the person's name. Never return them to the page.
        return { kind: "list", organizationDirectory: "legacy", twins: result.twins.map(({name,profileLabel,...t}, i) => ({
          ...t, name: `值守分身 ${i + 1}`, ...(t.profileId ? {profileLabel:"组织未验证"} : {})
        })), ...(result.profiles ? {profiles:result.profiles.map(({id}) => ({id,label:"组织未验证"}))} : {}) }
      }
      return result
    })
  } catch (error) { return userError(error, action) }
}
