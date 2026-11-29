import type { QcaRegion } from "../qca-ui/model.ts"

export const QCA_SETTINGS_MODEL_ID = /^[\w.-]{1,128}$/u
export const QCA_SETTINGS_EFFORT_ID = /^(?:none|low|medium|high|xhigh|max)$/u
export const QCA_SETTINGS_SKILL_ID = /^skill_[\w-]{1,128}$/u
export const QCA_SETTINGS_MCP_ID = /^[A-Za-z0-9_-]{1,128}$/u
export const QCA_SETTINGS_SKILL_VERSION = /^\d{1,32}$/u

/** Projected settings only. Backend configuration, credentials and transport stay in the adapter. */
export type AgentSettingSource = "default" | "override" | "disabled" | "unreported"
export type AgentSettingsAction = { available: true } | { available: false; reason: string }

export interface AgentModelOption {
  id: string
  name: string
  efforts?: AgentModelOption[]
}

export interface AgentSettingItem {
  id: string
  name: string
  detail?: string
  state?: string
  version?: string
  versions?: string[]
  bound?: boolean
  action?: AgentSettingsAction
}

export interface AgentSettingsSection {
  state: "reported" | "unreported" | "failed"
  items: AgentSettingItem[]
  vaults?: AgentSettingItem[]
  action: AgentSettingsAction
  reason?: string
}

export interface AgentSettingsView {
  model: {
    value?: string
    source: AgentSettingSource
    options: AgentModelOption[]
    canSet: AgentSettingsAction
    canInherit: AgentSettingsAction
    effort?: {
      value?: string
      options: AgentModelOption[]
      source: AgentSettingSource
      canSet: AgentSettingsAction
    }
  }
  skills: AgentSettingsSection
  mcp: AgentSettingsSection
  webFetch: AgentSettingsSection
  connections: AgentSettingsSection
}

export type AgentSettingsMutation =
  | { kind: "model"; mode: "set"; model: string; effort?: string }
  | { kind: "model"; mode: "inherit" }
  | { kind: "skill"; mode: "set"; id: string; version?: string }
  | { kind: "skill"; mode: "off" | "inherit"; id: string }
  | { kind: "vault"; mode: "set" | "off" | "inherit"; id: string }
  | { kind: "mcp"; mode: "set" | "off" | "inherit"; id: string }
  | { kind: "webFetch"; mode: "set" | "off" | "inherit" }

export interface AgentSessionModelOverride {
  model: string
  effort?: string
}

export type QcaConnectionHelp = "qoder" | "cursor" | "github"

export interface QcaIdentityConnectionTarget { region: QcaRegion; identityId: string }
export type QcaConnectionTarget = { botId: string } | QcaIdentityConnectionTarget
export type QcaConnectionAdd = QcaConnectionTarget & { vault: string; name: string }
export type QcaConnectionHelpInput = QcaConnectionTarget & { destination: QcaConnectionHelp }

const secretNamePattern = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/u
export function validQcaSecretName(name: unknown): name is string {
  return typeof name === "string" && secretNamePattern.test(name)
}
