// Where a proposed new Agent is meant to live (`agentPlacement`). The engine keeps the proposer's machine name as an opaque string; only
// this process knows the machines Flybots runs bots on, so only here is it turned into a target. The raw string is data: it is cleaned to
// one bounded line, compared case-insensitively with the names the app itself listed for the model (shared/house-rules.ts `machinesNote`:
// this computer is "desktop", a server is named as the user named it), and never executed or used as an id.
import { createHash } from "node:crypto"
import { plain } from "../shared/house-rules.ts"
import type { PlacementView } from "../shared/model.ts"
import { LOCAL_VOXLOOM_ID } from "./backends.ts"
import { LOCAL_MACHINE_LABEL } from "./servers.ts"

export interface Machine { botId: string; name: string }

/** The machines Flybots runs VoxLoom engines on: this computer first, then each server by the user's name. */
export const machinesOf = (servers: ReadonlyArray<{ id: string; name: string }>): Machine[] =>
  [{ botId: LOCAL_VOXLOOM_ID, name: LOCAL_MACHINE_LABEL }, ...servers.map((server) => ({ botId: server.id, name: server.name }))]

/** A proposer's machine name as data: one line, at most 80 characters; undefined when it is not a usable string. */
export function placementName(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined
  const name = plain(raw).replace(/\s+/gu, " ")
  return name === "" ? undefined : name
}

/** The target of a placement on the engine of `onBotId`: `here` when the named machine is that engine's own. */
export function resolvePlacement(raw: unknown, onBotId: string, machines: readonly Machine[]): PlacementView | undefined {
  const name = placementName(raw)
  if (name === undefined) return undefined
  const wanted = name.toLowerCase()
  const machine = machines.find((candidate) => plain(candidate.name).toLowerCase() === wanted)
  if (machine === undefined) return { name, target: "unknown" }
  return { name, target: machine.botId === onBotId ? "here" : { botId: machine.botId, name: plain(machine.name) } }
}

/**
 * The submission id of the Agent created for a placed Change: derived from the Change and the target, so a retry (after a failure, a
 * lost reply, a restart) replays the same creation on the target engine instead of making a second Agent.
 */
export const placedSubmission = (changeId: string, targetBotId: string): string =>
  `placed-${createHash("sha256").update(`${targetBotId}\u0000${changeId}`).digest("hex").slice(0, 32)}`
