// The SDK owns the duty wire types and validates engine replies. This file checks the untrusted chat-window action before IPC dispatch.
import type { DutyAction, DutyPatch, DutyResult as EngineDutyResult } from "../../vendor/voxloom-agent-client/src/index.ts"
export type { DutyAction, DutyGroup, DutyPatch, DutyTwin } from "../../vendor/voxloom-agent-client/src/index.ts"

/** Main attaches source capability after verifying metadata. Legacy labels can contain a personal name. */
export type DutyResult = Exclude<EngineDutyResult, {kind: "list"}> |
  (Extract<EngineDutyResult, {kind: "list"}> & { organizationDirectory?: "native" | "legacy" })

export interface DutyRequest {
  botId: string
  ownerAccountId: string
  agentId: string
  action: DutyAction
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u
const alias = /^[\p{L}\p{N}_-]{1,32}$/u
const unpairedSurrogate = /[\uD800-\uDFFF]/u
const controls = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/u
const object = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value)
function only(r: Record<string, unknown>, ...keys: string[]): void {
  if (Object.keys(r).some(key => !keys.includes(key))) throw new Error("Unexpected field in the group duty request.")
}
function id(value: unknown): string {
  if (typeof value !== "string" || !uuid.test(value)) throw new Error("Invalid group duty ID. Refresh the list and try again.")
  return value
}
function revision(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) throw new Error("A positive revision is required. Refresh the list and try again.")
  return value
}
function boolean(value: unknown): boolean {
  if (typeof value !== "boolean") throw new Error("Duty switches must be true or false.")
  return value
}

function readPatch(value: unknown): DutyPatch {
  if (!object(value) || !Object.keys(value).length) throw new Error("Choose at least one group setting to change.")
  const patch: DutyPatch = {}
  for (const [key, v] of Object.entries(value)) {
    switch (key) {
      case "enabled": case "defaultReceiver": case "monitorEnabled": case "selfTriggerEnabled": case "hostExecutionAuthorized":
        patch[key] = boolean(v)
        break
      case "instructions":
        if (typeof v !== "string" || v.length > 4000 || controls.test(v) || unpairedSurrogate.test(v)) throw new Error("Group instructions must be valid text of at most 4,000 characters.")
        patch.instructions = v
        break
      case "aliasOverride":
        if (v !== null && (!Array.isArray(v) || v.length > 8 || !Array.from(v).every(word => typeof word === "string" && alias.test(word)))) throw new Error("Use at most eight trigger names of 1–32 letters, digits, underscores or hyphens.")
        patch.aliasOverride = v === null ? null : [...v]
        break
      case "replyMode":
        if (v !== "approval" && v !== "automatic") throw new Error("Choose a valid reply mode.")
        patch.replyMode = v
        break
      case "monitorAction":
        if (v !== "owner" && v !== "group" && v !== "prompt") throw new Error("Choose a valid monitoring action.")
        patch.monitorAction = v
        break
      default: throw new Error("Unexpected setting in the group duty request.")
    }
  }
  return patch
}

export function readDutyAction(raw: unknown): DutyAction {
  if (!object(raw)) throw new Error("A group duty action is required.")
  const kind = raw.kind
  switch (kind) {
    case "list":
      only(raw, "kind", "refresh")
      if (raw.refresh !== undefined && raw.refresh !== true) throw Error("Invalid organization refresh request.")
      return raw.refresh ? { kind, refresh:true } : { kind }
    case "diagnose":
      only(raw, "kind")
      return {kind}
    case "login":
      only(raw, "kind", "targetId")
      return raw.targetId === undefined ? {kind} : {kind,targetId:id(raw.targetId)}
    case "loginStatus": case "cancelLogin":
      only(raw, "kind", "sessionId")
      return {kind,sessionId:id(raw.sessionId)}
    case "create": {
      only(raw, "kind", "profileId")
      if (raw.profileId === undefined) return { kind }
      if (typeof raw.profileId !== "string" || !(raw.profileId.startsWith("dws-") && uuid.test(raw.profileId.slice(4)))) throw new Error("Select a DingTalk organization from this engine and try again.")
      return { kind, profileId: raw.profileId }
    }
    case "search": {
      only(raw, "kind", "twinId", "query")
      if (typeof raw.query !== "string" || !raw.query.trim() || raw.query.length > 512 || /[\u0000-\u001F\u007F-\u009F]/u.test(raw.query) || unpairedSurrogate.test(raw.query)) throw new Error("Enter a group name on one line, up to 512 characters.")
      return { kind, twinId: id(raw.twinId), query: raw.query.trim() }
    }
    case "bind":
      only(raw, "kind", "twinId", "candidateId")
      return { kind, twinId: id(raw.twinId), candidateId: id(raw.candidateId) }
    case "toggleTwin":
      only(raw, "kind", "twinId", "expectedRevision", "enabled")
      return { kind, twinId: id(raw.twinId), expectedRevision: revision(raw.expectedRevision), enabled: boolean(raw.enabled) }
    case "configure":
      only(raw, "kind", "twinId", "groupId", "expectedRevision", "patch")
      return { kind, twinId: id(raw.twinId), groupId: id(raw.groupId), expectedRevision: revision(raw.expectedRevision), patch: readPatch(raw.patch) }
    default: throw new Error("Unknown group duty action. Reopen the Agent details and try again.")
  }
}
