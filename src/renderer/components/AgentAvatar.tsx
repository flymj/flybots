import type { BuiltinAgentIcon } from "../../shared/agent-icons.ts"

export function AgentAvatar({ icon }: { icon: BuiltinAgentIcon }) {
  return <span className="agent-avatar" data-icon={icon} aria-hidden="true"><span /></span>
}
