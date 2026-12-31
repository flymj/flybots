// A voice call with the key of a chat provider: the engine keeps that key and opens the provider's connection itself. What comes back
// here is the engine's own address and this app's credential for it; both stay in the main process.
import { AgentApiError, supportsProviderKeyReuse, type AgentBackend } from "../../vendor/voxloom-agent-client/src/index.ts"
import type { BackendRegistry } from "./backends.ts"
import { listProviders } from "./provider-admin.ts"
import type { VoiceKeyHolder } from "./voice.ts"

export function voiceKeyHolder(registry: BackendRegistry): VoiceKeyHolder {
  const known = (botId: string): void => {
    if (registry.get(botId)?.kind !== "voxloom") throw new AgentApiError("not_found", "这个语音服务商用的是另一个引擎里的密钥，现在没有连接那个引擎。请在 设置 → 模型 里重新选择。", 0)
  }
  return {
    async provider({ botId, providerId }) {
      known(botId)
      const listed = await listProviders(registry, botId)
      if (listed.status !== "ok") throw new AgentApiError("unsupported", listed.reason, 0)
      const found = listed.providers.find((item) => item.providerId === providerId)
      if (found === undefined) throw new AgentApiError("not_found", "提供密钥的服务商已经删除。请在 设置 → 模型 里重新选择。", 0)
      return found
    },
    async realtime({ botId, providerId }, options) {
      known(botId)
      return await registry.call(botId, async (backend: AgentBackend) => {
        if (!supportsProviderKeyReuse(await backend.meta()) || backend.providerRealtime === undefined) throw new AgentApiError("unsupported", "这个 VoxLoom 版本还不能共用密钥，请先更新。", 0)
        if (options.protocol === "gemini") {
          throw new AgentApiError("unsupported", "Google Gemini Live 暂不支持共用对话模型密钥，请直接填写 Gemini API Key。", 0)
        }
        return backend.providerRealtime(providerId, { model: options.model, protocol: options.protocol })
      })
    },
  }
}
