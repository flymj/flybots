export const DEFAULT_PM_HUB_URL = "https://voxloom.cloud.run";

export type PmHubTransport = "direct" | "relay";

export type { PmTraceItem } from "../qca-ui/pm-chat-model.ts";

export interface PmHubPeerEntry {
  pmId: string;
  username: string;
  name: string;
  clientKind: string;
  /** Server-assigned application namespace; absent on hubs that predate app-scope isolation. */
  appScope?: string;
  hostname: string;
  workspace?: string;
  publicKey: string;
  endpoints: string[];
  observedIp?: string;
  directPort?: number;
  online: boolean;
  updatedAt: number;
}

export interface PmHubSnapshot {
  loggedIn: boolean;
  serverUrl: string;
  username: string;
  connected: boolean;
  selfPmId: string;
  selfName: string;
  pms: PmHubPeerEntry[];
  error?: string;
}

export type PmHubCommand =
  | { op: "status" }
  | { op: "refresh" }
  | { op: "logout" }
  | { op: "register"; serverUrl?: string; username: string; password: string }
  | { op: "login"; serverUrl?: string; username: string; password: string };
