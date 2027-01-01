/**
 * Pure Node/Electron PM Hub client for Flybots Mac (`aerie.pm-hub.v1`).
 * Default hub: `https://voxloom.cloud.run` (editable to any IP or domain).
 * Direct-first X25519 + HKDF-SHA256 + AES-256-GCM P2P with Hub WebSocket ciphertext relay fallback.
 */
import {
  createCipheriv,
  createDecipheriv,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  randomUUID,
} from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer, type Server as HttpServer } from "node:http";
import { hostname as osHostname, networkInterfaces } from "node:os";
import { dirname, join } from "node:path";
import type { PmChatInput, PmChatSnapshot, PmContact, PmThread, PmTraceItem } from "../qca-ui/pm-chat-model.ts";
import { formatHubHostLabel, isFlybotsScopePeer, PM_HUB_APP_SCOPE, withAppScope } from "../shared/pm-hub-scope.ts";
import {
  DEFAULT_PM_HUB_URL,
  type PmHubCommand,
  type PmHubPeerEntry,
  type PmHubSnapshot,
  type PmHubTransport,
} from "../shared/pm-hub-types.ts";

export { DEFAULT_PM_HUB_URL, type PmHubCommand, type PmHubPeerEntry, type PmHubSnapshot, type PmHubTransport, type PmTraceItem };
const HKDF_INFO = Buffer.from("aerie.pm-hub.v1", "utf8");
const HKDF_SALT = Buffer.alloc(32, 0);
const MAX_BODY_BYTES = 512 * 1024;
const DIRECT_TIMEOUT_MS = 2_500;
const RELAY_TIMEOUT_MS = 30_000;
const PING_INTERVAL_MS = 20_000;
const PONG_TIMEOUT_MS = 45_000;

interface EncryptedBox {
  fromPmId: string;
  fromPublicKey: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

interface StoredState {
  version: 1;
  session: { serverUrl: string; username: string; token: string } | null;
  identity: { pmId: string; publicKey: string; privateKey: string } | null;
}

function isBareIpOrLocalHost(host: string): boolean {
  const lower = host.toLowerCase();
  if (lower === "localhost" || lower.endsWith(".local")) return true;
  if (lower.startsWith("[") && lower.endsWith("]")) return true;
  return /^\d{1,3}(?:\.\d{1,3}){3}$/.test(lower);
}

export function normalizeHubUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return DEFAULT_PM_HUB_URL;
  let candidate = trimmed;
  if (!/^https?:\/\//i.test(candidate)) {
    const hostPort = candidate.split("/")[0] ?? candidate;
    const isIpv6Bracket = hostPort.startsWith("[");
    const hasPort = isIpv6Bracket ? /\]:\d+$/.test(hostPort) : /:\d+$/.test(hostPort);
    const bareHost = isIpv6Bracket ? hostPort.replace(/:\d+$/, "") : (hostPort.split(":")[0] ?? hostPort);
    candidate = `${hasPort || isBareIpOrLocalHost(bareHost) ? "http://" : "https://"}${candidate}`;
  }
  const parsed = new URL(candidate);
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error("Hub URL must be http:// or https://.");
  if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error("Invalid hub URL.");
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, "")}`;
}

function hubWsUrl(serverUrl: string): string {
  const parsed = new URL(normalizeHubUrl(serverUrl));
  return `${parsed.protocol === "https:" ? "wss:" : "ws:"}//${parsed.host}${parsed.pathname.replace(/\/+$/, "")}/api/v1/ws`;
}

function generateKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync("x25519");
  return {
    publicKey: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    privateKey: privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url"),
  };
}

function deriveKey(privateB64: string, peerPublicB64: string): Buffer {
  const priv = createPrivateKey({ key: Buffer.from(privateB64, "base64url"), format: "der", type: "pkcs8" });
  const pub = createPublicKey({ key: Buffer.from(peerPublicB64, "base64url"), format: "der", type: "spki" });
  return Buffer.from(hkdfSync("sha256", diffieHellman({ privateKey: priv, publicKey: pub }), HKDF_SALT, HKDF_INFO, 32));
}

function aadFor(fromPmId: string, fromPub: string, toPub: string): Buffer {
  return Buffer.from(`${fromPmId}|${fromPub}|${toPub}`, "utf8");
}

function sealBox(priv: string, fromPmId: string, fromPub: string, toPub: string, payload: unknown): EncryptedBox {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", deriveKey(priv, toPub), iv);
  cipher.setAAD(aadFor(fromPmId, fromPub, toPub));
  const ct = Buffer.concat([cipher.update(JSON.stringify(payload), "utf8"), cipher.final()]);
  return {
    fromPmId,
    fromPublicKey: fromPub,
    iv: iv.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
    ciphertext: ct.toString("base64url"),
  };
}

function openBox<T = unknown>(priv: string, toPub: string, box: EncryptedBox): T {
  const decipher = createDecipheriv("aes-256-gcm", deriveKey(priv, box.fromPublicKey), Buffer.from(box.iv, "base64url"));
  decipher.setAAD(aadFor(box.fromPmId, box.fromPublicKey, toPub));
  decipher.setAuthTag(Buffer.from(box.tag, "base64url"));
  const plain = Buffer.concat([decipher.update(Buffer.from(box.ciphertext, "base64url")), decipher.final()]);
  return JSON.parse(plain.toString("utf8")) as T;
}

function isBox(v: unknown): v is EncryptedBox {
  if (!v || typeof v !== "object" || Array.isArray(v)) return false;
  const r = v as Record<string, unknown>;
  return typeof r.fromPmId === "string" && typeof r.fromPublicKey === "string" &&
    typeof r.iv === "string" && typeof r.tag === "string" && typeof r.ciphertext === "string";
}

function collectEndpoints(port: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entries of Object.values(networkInterfaces())) {
    if (!entries) continue;
    for (const e of entries) {
      if (e.family !== "IPv4" || e.internal) continue;
      const url = `http://${e.address}:${port}`;
      if (!seen.has(url)) { seen.add(url); out.push(url); }
    }
  }
  const loopback = `http://127.0.0.1:${port}`;
  if (!seen.has(loopback)) out.push(loopback);
  return out;
}

function readState(file: string): StoredState {
  if (!existsSync(file)) return { version: 1, session: null, identity: null };
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<StoredState>;
    if (raw.version === 1) {
      return {
        version: 1,
        session: raw.session ?? null,
        identity: raw.identity ?? null,
      };
    }
  } catch {
    // Fall back to empty.
  }
  return { version: 1, session: null, identity: null };
}

function writeState(file: string, state: StoredState): void {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  renameSync(tmp, file);
  try { chmodSync(file, 0o600); } catch { /* ignore */ }
}

async function fetchJson<T>(url: string, init: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const res = await fetch(url, {
      ...init,
      signal: controller.signal,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) throw new Error(typeof data.error === "string" ? data.error : `HTTP ${res.status}`);
    return data as T;
  } finally {
    clearTimeout(timer);
  }
}

export interface LocalHubAgent {
  agentId: string;
  name: string;
}

export interface LocalAgentPollResult {
  status: "working" | "completed" | "failed";
  reply?: string;
  partialReply?: string;
  trace?: PmTraceItem[];
  error?: string;
}

export interface FlybotsPmHubOptions {
  home: string;
  name?: string;
  disableDirectListener?: boolean;
  autoConnect?: boolean;
  listLocalAgents?: () => Promise<LocalHubAgent[]>;
  runLocalAgent?: (input: { agentId?: string; message: string }) => Promise<string>;
  startLocalAgentRun?: (input: { agentId?: string; message: string; messageId: string }) => Promise<{ taskId: string }>;
  pollLocalAgentRun?: (input: { agentId?: string; taskId: string }) => Promise<LocalAgentPollResult>;
  readLocalAgentHistory?: (input: { agentId?: string; limit: number }) => Promise<Array<{ id: string; role: "user" | "assistant"; text: string; createdAt: number }>>;
  onChanged?: (snapshot: PmHubSnapshot) => void;
  onChatChanged?: (contactId: string, snapshot: PmChatSnapshot) => void;
}

interface RemoteJobRecord {
  messageId: string;
  taskId?: string;
  agentId?: string;
  targetPmId?: string;
  status: "working" | "completed" | "failed";
  reply?: string;
  partialReply?: string;
  trace?: PmTraceItem[];
  error?: string;
  historyCommitted?: boolean;
}

interface OutboundPeerState {
  messages: PmThread["messages"];
  transport?: PmHubTransport;
  queue: Array<{ messageId: string; text: string }>;
  activeMessageId?: string | undefined;
  activeTaskId?: string | undefined;
  activeAccepted?: boolean | undefined;
  activeBaselineIds?: Set<string> | undefined;
  activeMatchedRemoteUserId?: string | undefined;
  activeTrace?: PmTraceItem[] | undefined;
  partialReply?: string | undefined;
  replyTraces: Map<string, PmTraceItem[]>;
  pendingTraceByReplyText: Map<string, { afterUserId?: string | undefined; text: string; trace: PmTraceItem[] }>;
  workerRunning: boolean;
  notice?: string | undefined;
}

export function createFlybotsPmHub(options: FlybotsPmHubOptions) {
  const storeFile = join(options.home, "pm-hub.json");
  const selfName = options.name?.trim() || `${osHostname()} (Flybots)`;
  let state = readState(storeFile);
  if (!state.identity) {
    state = { ...state, identity: { pmId: `pm_${randomUUID()}`, ...generateKeyPair() } };
    writeState(storeFile, state);
  }
  const identity = state.identity!;

  let ws: WebSocket | null = null;
  let httpServer: HttpServer | null = null;
  let directPort: number | undefined;
  let directEndpoints: string[] = [];
  let connected = false;
  let closed = false;
  let lastError: string | undefined;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let syncTimer: ReturnType<typeof setInterval> | null = null;
  let pingTimer: ReturnType<typeof setInterval> | null = null;
  let probeTimer: ReturnType<typeof setTimeout> | null = null;
  let lastPongAt = 0;
  let pms: PmHubPeerEntry[] = [];
  let primaryPmId = identity.pmId;
  let selfPmIds = new Set<string>([identity.pmId]);
  const selfNamesByPmId = new Map<string, string>([[identity.pmId, selfName]]);
  const incomingJobs = new Map<string, RemoteJobRecord>();
  const taskIdToMessageId = new Map<string, string>();
  const localHistory = new Map<string, Array<{ id: string; role: "user" | "assistant"; text: string; createdAt: number }>>();
  const pendingRelays = new Map<string, { resolve: (b: EncryptedBox) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const threadsByPeer = new Map<string, OutboundPeerState>();

  const rememberTaskIdMapping = (target: string, taskId: string, messageId: string) => {
    const key = `${target}::${taskId}`;
    taskIdToMessageId.set(key, messageId);
    if (taskIdToMessageId.size > 500) {
      const oldest = taskIdToMessageId.keys().next().value;
      if (oldest !== undefined) taskIdToMessageId.delete(oldest);
    }
  };

  const canonicalizeHistoryRows = (
    target: string,
    rows: Array<{ id: string; role: "user" | "assistant"; text: string; createdAt: number }>,
  ) =>
    rows.map((row) => {
      if (row.id.endsWith(":u")) {
        const mapped = taskIdToMessageId.get(`${target}::${row.id.slice(0, -2)}`);
        if (mapped) return { ...row, id: mapped };
      } else if (row.id.endsWith(":a")) {
        const mapped = taskIdToMessageId.get(`${target}::${row.id.slice(0, -2)}`);
        if (mapped) return { ...row, id: `${mapped}:a` };
      }
      return row;
    });

  const isSelfPmId = (pmId: string): boolean =>
    selfPmIds.has(pmId) || pmId === identity.pmId || pmId.startsWith(`${identity.pmId}::`);

  const status = (): PmHubSnapshot => ({
    loggedIn: state.session !== null,
    serverUrl: state.session?.serverUrl ?? "",
    username: state.session?.username ?? "",
    connected,
    selfPmId: identity.pmId,
    selfName,
    pms: pms.map((p) => ({ ...p, endpoints: [...p.endpoints] })),
    ...(lastError ? { error: lastError } : {}),
  });

  const emit = () => options.onChanged?.(status());

  const applyPollResult = (job: RemoteJobRecord, polled: LocalAgentPollResult) => {
    job.status = polled.status;
    if (polled.trace) job.trace = polled.trace;
    if (polled.partialReply !== undefined) job.partialReply = polled.partialReply;
    if (polled.reply !== undefined) job.reply = polled.reply;
    if (polled.error !== undefined) job.error = polled.error;
    if (job.status === "completed" && !job.historyCommitted && job.targetPmId) {
      job.historyCommitted = true;
      const history = localHistory.get(job.targetPmId) ?? [];
      history.push({ id: `${job.messageId}:a`, role: "assistant", text: job.reply || "已完成。", createdAt: Date.now() });
      if (history.length > 80) history.splice(0, history.length - 80);
      localHistory.set(job.targetPmId, history);
    }
  };

  const toPublicJob = (job: RemoteJobRecord): Record<string, unknown> => ({
    messageId: job.messageId,
    ...(job.taskId ? { taskId: job.taskId } : {}),
    status: job.status,
    ...(job.reply !== undefined ? { reply: job.reply } : {}),
    ...(job.status === "working" && job.partialReply ? { partialReply: job.partialReply } : {}),
    ...(job.trace && job.trace.length > 0 ? { trace: job.trace } : {}),
    ...(job.error !== undefined ? { error: job.error } : {}),
  });

  const handleIncomingBox = async (box: EncryptedBox, targetPmId?: string): Promise<EncryptedBox> => {
    const resolvedTarget = targetPmId && isSelfPmId(targetPmId) ? targetPmId : identity.pmId;
    const agentId = resolvedTarget.startsWith(`${identity.pmId}::`)
      ? resolvedTarget.slice(identity.pmId.length + 2)
      : undefined;
    const agentName = selfNamesByPmId.get(resolvedTarget) ?? selfName;

    let responsePayload: { ok: boolean; result?: unknown; error?: string };
    try {
      const req = openBox<{ method?: string; params?: Record<string, unknown> }>(
        identity.privateKey,
        identity.publicKey,
        box,
      );
      const method = req.method ?? "";
      const params = req.params ?? {};

      if (method === "pm.info") {
        responsePayload = {
          ok: true,
          result: { pmId: resolvedTarget, name: agentName, clientKind: "flybots", hostname: osHostname() },
        };
      } else if (method === "pm.history") {
        const limit = typeof params.limit === "number" ? Math.max(1, Math.min(params.limit, 100)) : 40;
        let rows = localHistory.get(resolvedTarget) ?? [];
        if (options.readLocalAgentHistory) {
          try {
            rows = canonicalizeHistoryRows(
              resolvedTarget,
              await options.readLocalAgentHistory({ ...(agentId ? { agentId } : {}), limit }),
            );
          } catch {
            // Fall back to cached local history.
          }
        }
        responsePayload = { ok: true, result: { messages: rows.slice(-limit) } };
      } else if (method === "pm.poll") {
        const messageId = typeof params.messageId === "string" ? params.messageId : "";
        const job = incomingJobs.get(`${resolvedTarget}::${messageId}`);
        if (!job) {
          responsePayload = { ok: false, error: "Message not found." };
        } else {
          if (job.status === "working" && job.taskId && options.pollLocalAgentRun) {
            try {
              const polled = await options.pollLocalAgentRun({
                ...(job.agentId ? { agentId: job.agentId } : {}),
                taskId: job.taskId,
              });
              applyPollResult(job, polled);
            } catch {
              // Return last known working snapshot on transient poll failure.
            }
          }
          responsePayload = { ok: true, result: toPublicJob(job) };
        }
      } else if (method === "pm.send") {
        const messageId = typeof params.messageId === "string" && params.messageId.trim()
          ? params.messageId.trim()
          : randomUUID();
        const jobKey = `${resolvedTarget}::${messageId}`;
        const text = typeof params.text === "string" ? params.text.trim() : "";
        if (!text) {
          responsePayload = { ok: false, error: "Message text is required." };
        } else {
          const existing = incomingJobs.get(jobKey);
          if (existing) {
            if (existing.status === "working" && existing.taskId && options.pollLocalAgentRun) {
              try {
                applyPollResult(existing, await options.pollLocalAgentRun({
                  ...(existing.agentId ? { agentId: existing.agentId } : {}),
                  taskId: existing.taskId,
                }));
              } catch { /* ignore */ }
            }
            responsePayload = { ok: true, result: toPublicJob(existing) };
          } else if (options.startLocalAgentRun) {
            const job: RemoteJobRecord = {
              messageId,
              targetPmId: resolvedTarget,
              ...(agentId ? { agentId } : {}),
              status: "working",
              trace: [{ id: "start", kind: "status", label: "Working on Mac…", status: "running", at: Date.now() }],
            };
            incomingJobs.set(jobKey, job);
            const history = localHistory.get(resolvedTarget) ?? [];
            history.push({ id: messageId, role: "user", text, createdAt: Date.now() });
            if (history.length > 80) history.splice(0, history.length - 80);
            localHistory.set(resolvedTarget, history);
            try {
              const started = await options.startLocalAgentRun({
                ...(agentId ? { agentId } : {}),
                message: text,
                messageId,
              });
              job.taskId = started.taskId;
              rememberTaskIdMapping(resolvedTarget, started.taskId, messageId);
              if (options.pollLocalAgentRun) {
                try {
                  applyPollResult(job, await options.pollLocalAgentRun({
                    ...(agentId ? { agentId } : {}),
                    taskId: started.taskId,
                  }));
                } catch { /* keep working snapshot */ }
              }
            } catch (err) {
              job.status = "failed";
              job.error = err instanceof Error ? err.message : String(err);
            }
            responsePayload = { ok: true, result: toPublicJob(job) };
          } else if (!options.runLocalAgent) {
            const failedJob: RemoteJobRecord = { messageId, status: "failed", error: "Local agent execution is not configured on this Mac." };
            incomingJobs.set(jobKey, failedJob);
            responsePayload = { ok: true, result: toPublicJob(failedJob) };
          } else {
            const job: RemoteJobRecord = { messageId, targetPmId: resolvedTarget, status: "working" };
            incomingJobs.set(jobKey, job);
            const history = localHistory.get(resolvedTarget) ?? [];
            history.push({ id: messageId, role: "user", text, createdAt: Date.now() });
            try {
              const reply = await options.runLocalAgent({ ...(agentId ? { agentId } : {}), message: text });
              job.status = "completed";
              job.reply = reply;
              job.historyCommitted = true;
              history.push({ id: `${messageId}:a`, role: "assistant", text: reply, createdAt: Date.now() });
              if (history.length > 80) history.splice(0, history.length - 80);
              localHistory.set(resolvedTarget, history);
            } catch (err) {
              job.status = "failed";
              job.error = err instanceof Error ? err.message : String(err);
              localHistory.set(resolvedTarget, history);
            }
            responsePayload = { ok: true, result: toPublicJob(job) };
          }
        }
      } else {
        responsePayload = { ok: false, error: `Unsupported RPC method: ${method}` };
      }
    } catch (err) {
      responsePayload = { ok: false, error: err instanceof Error ? err.message : "Failed to decrypt or handle request." };
    }

    return sealBox(identity.privateKey, resolvedTarget, identity.publicKey, box.fromPublicKey, responsePayload);
  };

  const syncLocalAgents = async (): Promise<void> => {
    if (closed || !connected || !ws || ws.readyState !== WebSocket.OPEN) return;
    let agents: LocalHubAgent[] = [];
    if (options.listLocalAgents) {
      try {
        agents = (await options.listLocalAgents()).filter((a) => a.agentId && a.name);
      } catch {
        agents = [];
      }
    }
    const entries = agents.length > 0
      ? agents.slice(0, 24).map((a) => ({
        pmId: `${identity.pmId}::${a.agentId}`,
        name: a.name,
        clientKind: "flybots",
        hostname: osHostname(),
        publicKey: identity.publicKey,
        endpoints: directEndpoints,
        ...(directPort ? { directPort } : {}),
      }))
      : [{
        pmId: identity.pmId,
        name: selfName,
        clientKind: "flybots",
        hostname: osHostname(),
        publicKey: identity.publicKey,
        endpoints: directEndpoints,
        ...(directPort ? { directPort } : {}),
      }];
    const nextIds = new Set<string>([identity.pmId]);
    selfNamesByPmId.clear();
    selfNamesByPmId.set(identity.pmId, selfName);
    for (const entry of entries) {
      nextIds.add(entry.pmId);
      selfNamesByPmId.set(entry.pmId, entry.name);
    }
    selfPmIds = nextIds;
    primaryPmId = entries[0]?.pmId ?? identity.pmId;
    try {
      ws.send(JSON.stringify(withAppScope({ type: "sync_pms", pms: entries })));
    } catch {
      // Ignore closing socket.
    }
  };

  const stopTransport = () => {
    connected = false;
    primaryPmId = identity.pmId;
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (syncTimer) { clearInterval(syncTimer); syncTimer = null; }
    if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
    if (probeTimer) { clearTimeout(probeTimer); probeTimer = null; }
    for (const [id, p] of pendingRelays) {
      clearTimeout(p.timer);
      p.reject(new Error("PM hub disconnected."));
      pendingRelays.delete(id);
    }
    try { ws?.close(1000, "closed"); } catch { /* ignore */ }
    ws = null;
    if (httpServer) {
      httpServer.close();
      httpServer = null;
      directPort = undefined;
      directEndpoints = [];
    }
  };

  const forceReconnect = () => {
    if (closed || !state.session) return;
    if (probeTimer) { clearTimeout(probeTimer); probeTimer = null; }
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    const old = ws;
    ws = null;
    connected = false;
    for (const [id, p] of pendingRelays) {
      clearTimeout(p.timer);
      p.reject(new Error("PM hub reconnecting."));
      pendingRelays.delete(id);
    }
    if (old) {
      try { old.close(4008, "keepalive_timeout"); } catch { /* ignore */ }
    }
    reconnectAttempt = 0;
    emit();
    connectWs();
  };

  const ensureConnected = () => {
    if (closed || !state.session) return;
    if (!connected || !ws || ws.readyState !== WebSocket.OPEN) {
      if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
      reconnectAttempt = 0;
      connectWs();
      return;
    }
    const sentAt = Date.now();
    try {
      ws.send(JSON.stringify(withAppScope({ type: "ping", at: sentAt })));
    } catch {
      forceReconnect();
      return;
    }
    if (probeTimer) clearTimeout(probeTimer);
    probeTimer = setTimeout(() => {
      probeTimer = null;
      if (closed || !connected) return;
      if (lastPongAt < sentAt) forceReconnect();
    }, 4_000);
    probeTimer.unref?.();
  };

  const startDirectListener = () => {
    if (options.disableDirectListener || httpServer) return;
    try {
      const srv = createHttpServer((req, res) => {
        if (req.method !== "POST" || req.url !== "/p2p/v1/rpc") {
          res.writeHead(404).end();
          return;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        req.on("data", (c: Buffer) => {
          size += c.length;
          if (size > MAX_BODY_BYTES) { req.destroy(); return; }
          chunks.push(c);
        });
        req.on("end", () => {
          void (async () => {
            try {
              const raw = JSON.parse(Buffer.concat(chunks).toString("utf8"));
              if (!isBox(raw)) {
                res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ ok: false }));
                return;
              }
              const targetHeader = req.headers["x-pm-target"];
              const targetPmId = typeof targetHeader === "string" ? targetHeader.trim() : undefined;
              const replyBox = await handleIncomingBox(raw, targetPmId);
              res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(replyBox));
            } catch {
              res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ ok: false }));
            }
          })();
        });
      });
      srv.listen(0, "0.0.0.0", () => {
        const addr = srv.address();
        if (addr && typeof addr === "object") {
          directPort = addr.port;
          directEndpoints = collectEndpoints(directPort);
          if (connected && ws?.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify(withAppScope({ type: "update_links", endpoints: directEndpoints, directPort })));
          }
        }
      });
      srv.unref?.();
      httpServer = srv;
    } catch {
      httpServer = null;
    }
  };

  const connectWs = () => {
    if (closed || !state.session) return;
    const session = state.session;
    startDirectListener();
    const socket = new WebSocket(hubWsUrl(session.serverUrl));
    ws = socket;

    socket.addEventListener("open", () => {
      if (closed || ws !== socket) return;
      lastPongAt = Date.now();
      socket.send(JSON.stringify(withAppScope({ type: "auth", token: session.token })));
    });
    socket.addEventListener("message", (event) => {
      if (closed || ws !== socket) return;
      lastPongAt = Date.now();
      let msg: Record<string, unknown>;
      try {
        const parsed = JSON.parse(String(event.data));
        if (!parsed || typeof parsed !== "object") return;
        msg = parsed as Record<string, unknown>;
      } catch { return; }

      if (msg.type === "pong") {
        return;
      }

      if (msg.type === "authed") {
        connected = true;
        lastPongAt = Date.now();
        reconnectAttempt = 0;
        lastError = undefined;
        if (Array.isArray(msg.pms)) pms = (msg.pms as PmHubPeerEntry[]).filter(isFlybotsScopePeer);
        try {
          socket.send(JSON.stringify(withAppScope({
            type: "register_pm",
            pmId: identity.pmId,
            name: selfName,
            clientKind: "flybots",
            hostname: osHostname(),
            publicKey: identity.publicKey,
            endpoints: directEndpoints,
            ...(directPort ? { directPort } : {}),
          })));
        } catch {
          // Ignore closing socket.
        }
        void syncLocalAgents();
        for (const [peerId, peerState] of threadsByPeer) {
          if (peerState.queue.length > 0 && pms.find((p) => p.pmId === peerId)?.online !== false) {
            void drainPeerQueue(peerId);
          }
        }
        if (!syncTimer) {
          syncTimer = setInterval(() => { void syncLocalAgents(); }, 30_000);
          syncTimer.unref?.();
        }
        if (!pingTimer) {
          pingTimer = setInterval(() => {
            if (!connected || !ws || ws.readyState !== WebSocket.OPEN) return;
            if (lastPongAt > 0 && Date.now() - lastPongAt > PONG_TIMEOUT_MS) {
              forceReconnect();
              return;
            }
            try { ws.send(JSON.stringify(withAppScope({ type: "ping", at: Date.now() }))); }
            catch { forceReconnect(); }
          }, PING_INTERVAL_MS);
          pingTimer.unref?.();
        }
        emit();
        return;
      }
      if (msg.type === "pms" && Array.isArray(msg.pms)) {
        pms = (msg.pms as PmHubPeerEntry[]).filter(isFlybotsScopePeer);
        for (const peer of pms) {
          if (peer.online && threadsByPeer.get(peer.pmId)?.queue.length) {
            void drainPeerQueue(peer.pmId);
          }
        }
        emit();
        return;
      }
      if (msg.type === "relay") {
        const reqId = typeof msg.reqId === "string" ? msg.reqId : "";
        const fromPmId = typeof msg.fromPmId === "string" ? msg.fromPmId : "";
        const toPmId = typeof msg.toPmId === "string" ? msg.toPmId : undefined;
        const box = msg.box;
        if (!reqId || !fromPmId || !isBox(box)) return;
        void handleIncomingBox(box, toPmId).then((replyBox) => {
          if (ws === socket && socket.readyState === WebSocket.OPEN) {
            socket.send(JSON.stringify(withAppScope({ type: "relay_reply", reqId, toPmId: fromPmId, box: replyBox })));
          }
        });
        return;
      }
      if (msg.type === "relay_reply") {
        const reqId = typeof msg.reqId === "string" ? msg.reqId : "";
        const pending = pendingRelays.get(reqId);
        if (!pending) return;
        pendingRelays.delete(reqId);
        clearTimeout(pending.timer);
        if (isBox(msg.box)) pending.resolve(msg.box);
        else pending.reject(new Error("Invalid relay response."));
        return;
      }
      if (msg.type === "relay_error") {
        const reqId = typeof msg.reqId === "string" ? msg.reqId : "";
        const pending = pendingRelays.get(reqId);
        if (!pending) return;
        pendingRelays.delete(reqId);
        clearTimeout(pending.timer);
        pending.reject(new Error(typeof msg.code === "string" ? msg.code : "relay_error"));
        return;
      }
      if (msg.type === "error" && msg.code === "scope_mismatch") {
        lastError = "This session belongs to another app's hub scope. Please sign in again.";
        emit();
      }
    });
    socket.addEventListener("close", (event) => {
      if (ws === socket) ws = null;
      connected = false;
      if (event.code === 4001 || event.code === 4002) {
        if (!lastError?.includes("scope")) lastError = "Session expired. Please sign in again.";
        emit();
        return;
      }
      emit();
      if (!closed && state.session && !reconnectTimer) {
        const delay = Math.min(15_000, 1_000 * 2 ** Math.min(reconnectAttempt++, 4));
        reconnectTimer = setTimeout(() => { reconnectTimer = null; connectWs(); }, delay);
        reconnectTimer.unref?.();
      }
    });
    socket.addEventListener("error", () => {
      if (!connected) { lastError = "Unable to connect to PM hub."; emit(); }
    });
  };

  const waitConnected = async (timeoutMs = 5_000) => {
    const deadline = Date.now() + timeoutMs;
    while (!connected && !closed && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 40));
    }
  };

  const refreshPms = async (): Promise<PmHubSnapshot> => {
    if (!state.session) return status();
    const res = await fetchJson<{ pms: PmHubPeerEntry[] }>(`${state.session.serverUrl}/api/v1/pms`, {
      method: "GET",
      headers: { authorization: `Bearer ${state.session.token}` },
    });
    pms = res.pms.filter(isFlybotsScopePeer);
    emit();
    return status();
  };

  const callPeer = async <T = unknown>(
    targetPmId: string,
    method: "pm.info" | "pm.history" | "pm.send" | "pm.poll",
    params: Record<string, unknown> = {},
  ): Promise<{ transport: PmHubTransport; result: T }> => {
    let target = pms.find((p) => p.pmId === targetPmId);
    if (!target) {
      await refreshPms().catch(() => undefined);
      target = pms.find((p) => p.pmId === targetPmId);
    }
    if (!target) throw new Error("Target PM is offline or not in your account.");
    const box = sealBox(identity.privateKey, primaryPmId, identity.publicKey, target.publicKey, { method, params });

    const candidates = [...new Set([
      ...target.endpoints,
      ...(target.observedIp && target.directPort ? [`http://${target.observedIp}:${target.directPort}`] : []),
    ])];
    for (const ep of candidates) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), DIRECT_TIMEOUT_MS);
      try {
        const resp = await fetch(`${ep}/p2p/v1/rpc`, {
          method: "POST",
          headers: { "content-type": "application/json", "x-pm-target": target.pmId },
          body: JSON.stringify(box),
          signal: controller.signal,
        });
        if (!resp.ok) continue;
        const replyBox = await resp.json();
        if (!isBox(replyBox) || replyBox.fromPmId !== target.pmId || replyBox.fromPublicKey !== target.publicKey) continue;
        const opened = openBox<{ ok: boolean; result?: T; error?: string }>(identity.privateKey, identity.publicKey, replyBox);
        if (!opened.ok) throw new Error(opened.error || "Remote PM rejected request.");
        return { transport: "direct", result: opened.result as T };
      } catch (err) {
        if (err instanceof Error && !/abort|timeout|fetch|ECONN|ENET|EHOST|socket|network/i.test(err.message)) throw err;
      } finally {
        clearTimeout(timer);
      }
    }

    if (!connected || ws?.readyState !== WebSocket.OPEN) {
      throw new Error("Direct P2P unreachable and hub relay is offline.");
    }
    const reqId = randomUUID();
    const replyBox = await new Promise<EncryptedBox>((resolve, reject) => {
      const timer = setTimeout(() => {
        pendingRelays.delete(reqId);
        reject(new Error("Relay request timed out."));
      }, RELAY_TIMEOUT_MS);
      pendingRelays.set(reqId, { resolve, reject, timer });
      ws!.send(JSON.stringify(withAppScope({ type: "relay", reqId, toPmId: target!.pmId, box })));
    });
    const opened = openBox<{ ok: boolean; result?: T; error?: string }>(identity.privateKey, identity.publicKey, replyBox);
    if (!opened.ok) throw new Error(opened.error || "Remote PM rejected request.");
    return { transport: "relay", result: opened.result as T };
  };

  const listAsPmContacts = (): PmContact[] => {
    if (!state.session) return [];
    return pms
      .filter((p) => !isSelfPmId(p.pmId) && isFlybotsScopePeer(p))
      .map((p): PmContact => {
        const host = formatHubHostLabel(p.hostname);
        return {
          id: `hub:${p.pmId}`,
          name: p.name,
          fingerprint: p.pmId,
          state: "active",
          online: p.online,
          ...(host ? { hostname: host } : {}),
          status: p.online
            ? (host ? `${host} · P2P` : `${p.clientKind} · P2P`)
            : (host ? `Offline · ${host} · messages will queue` : "Offline · messages will queue"),
        };
      });
  };

  const ensurePeerState = (pmId: string): OutboundPeerState => {
    let entry = threadsByPeer.get(pmId);
    if (!entry) {
      entry = {
        messages: [],
        queue: [],
        replyTraces: new Map(),
        pendingTraceByReplyText: new Map(),
        workerRunning: false,
      };
      threadsByPeer.set(pmId, entry);
    }
    return entry;
  };

  const resetActiveTurn = (entry: OutboundPeerState) => {
    entry.activeMessageId = undefined;
    entry.activeTaskId = undefined;
    entry.activeAccepted = undefined;
    entry.activeBaselineIds = undefined;
    entry.activeMatchedRemoteUserId = undefined;
    entry.activeTrace = undefined;
    entry.partialReply = "";
  };

  const beginActiveTurn = (entry: OutboundPeerState, messageId: string) => {
    const queuedIds = new Set(entry.queue.map((q) => q.messageId));
    entry.activeMessageId = messageId;
    entry.activeTaskId = undefined;
    entry.activeAccepted = false;
    entry.activeBaselineIds = new Set(
      entry.messages
        .filter((m) => m.id !== messageId && !queuedIds.has(m.id))
        .map((m) => m.id),
    );
    entry.activeMatchedRemoteUserId = undefined;
    entry.activeTrace = [];
    entry.partialReply = "";
    entry.notice = "";
  };

  const isActiveUserMessage = (entry: OutboundPeerState, msgId: string, messageId: string): boolean =>
    msgId === messageId
    || (entry.activeMatchedRemoteUserId !== undefined && msgId === entry.activeMatchedRemoteUserId)
    || (entry.activeTaskId !== undefined && msgId === `${entry.activeTaskId}:u`);

  const recordReplyTrace = (
    entry: OutboundPeerState,
    ids: Array<string | undefined>,
    trace: PmTraceItem[],
    fallbackMatch?: { afterUserId?: string | undefined; text: string },
  ) => {
    if (trace.length === 0) return;
    for (const id of ids) {
      if (!id) continue;
      entry.replyTraces.set(id, trace);
      if (entry.replyTraces.size > 120) {
        const oldest = entry.replyTraces.keys().next().value;
        if (oldest !== undefined) entry.replyTraces.delete(oldest);
      }
    }
    if (fallbackMatch && fallbackMatch.text) {
      const key = `${fallbackMatch.afterUserId ?? ""}::${fallbackMatch.text}`;
      entry.pendingTraceByReplyText.set(key, { afterUserId: fallbackMatch.afterUserId, text: fallbackMatch.text, trace });
      if (entry.pendingTraceByReplyText.size > 40) {
        const oldest = entry.pendingTraceByReplyText.keys().next().value;
        if (oldest !== undefined) entry.pendingTraceByReplyText.delete(oldest);
      }
    }
  };

  const settleTrace = (trace: PmTraceItem[] | undefined): PmTraceItem[] =>
    (trace ?? []).map((t) => ({ ...t, status: t.status === "running" ? ("done" as const) : t.status }));

  const completeOutboundTurn = (
    entry: OutboundPeerState,
    messageId: string,
    replyText: string,
    rawTrace: PmTraceItem[] | undefined,
  ) => {
    const finalTrace = settleTrace(rawTrace && rawTrace.length > 0 ? rawTrace : entry.activeTrace);
    const queuedIds = new Set(entry.queue.map((q) => q.messageId));
    let userIdx = entry.messages.findIndex((m) => isActiveUserMessage(entry, m.id, messageId));
    if (userIdx >= 0) {
      const matchedId = entry.messages[userIdx]!.id;
      // Drop any secondary duplicate copy of the active user message if both local and remote IDs somehow existed.
      entry.messages = entry.messages
        .filter((m, i) => i === userIdx || !isActiveUserMessage(entry, m.id, messageId))
        .map((m) => (m.id === matchedId ? { ...m, delivery: "sent" as const } : m));
      userIdx = entry.messages.findIndex((m) => m.id === matchedId);
    }
    const matchedUserId = userIdx >= 0 ? entry.messages[userIdx]!.id : entry.activeMatchedRemoteUserId;
    const derivedReplyId = matchedUserId?.endsWith(":u")
      ? `${matchedUserId.slice(0, -2)}:a`
      : entry.activeTaskId
        ? `${entry.activeTaskId}:a`
        : `${messageId}:a`;
    const candidateReplyIds = new Set<string>([
      `${messageId}:a`,
      derivedReplyId,
      ...(entry.activeTaskId ? [`${entry.activeTaskId}:a`] : []),
    ]);
    const trimmedReply = replyText.trim();
    const existingReplyIdx = entry.messages.findIndex((m, idx) => {
      if (candidateReplyIds.has(m.id)) return true;
      if (userIdx >= 0 && idx > userIdx && m.role === "ROLE_AGENT" && m.text.trim() === trimmedReply) return true;
      return false;
    });
    if (existingReplyIdx >= 0) {
      const existingReply = entry.messages[existingReplyIdx]!;
      if (finalTrace.length > 0) {
        entry.messages = entry.messages.map((m, idx) => (idx === existingReplyIdx ? { ...m, trace: finalTrace } : m));
        recordReplyTrace(entry, [existingReply.id, `${messageId}:a`, derivedReplyId, entry.activeTaskId ? `${entry.activeTaskId}:a` : undefined], finalTrace, {
          afterUserId: matchedUserId,
          text: trimmedReply,
        });
      }
      return;
    }
    const replyMsg: PmThread["messages"][number] = {
      id: derivedReplyId,
      role: "ROLE_AGENT",
      text: replyText,
      ...(finalTrace.length > 0 ? { trace: finalTrace } : {}),
    };
    const firstQueuedIdx = entry.messages.findIndex((m) => queuedIds.has(m.id));
    if (firstQueuedIdx >= 0) {
      entry.messages = [
        ...entry.messages.slice(0, firstQueuedIdx),
        replyMsg,
        ...entry.messages.slice(firstQueuedIdx),
      ];
    } else {
      entry.messages = [...entry.messages, replyMsg];
    }
    recordReplyTrace(entry, [derivedReplyId, `${messageId}:a`, entry.activeTaskId ? `${entry.activeTaskId}:a` : undefined], finalTrace, {
      afterUserId: matchedUserId,
      text: trimmedReply,
    });
  };

  const failOutboundTurn = (entry: OutboundPeerState, messageId: string, errMsg: string) => {
    entry.notice = errMsg;
    entry.messages = entry.messages.map((m) =>
      isActiveUserMessage(entry, m.id, messageId) ? { ...m, delivery: "failed" as const, error: errMsg } : m,
    );
  };

  const reconcileOutboundHistory = (
    entry: OutboundPeerState,
    mapped: PmThread["messages"],
  ) => {
    const existingById = new Map(entry.messages.map((m) => [m.id, m]));
    const merged: PmThread["messages"] = mapped.map((m, idx) => {
      const existingTrace = existingById.get(m.id)?.trace ?? entry.replyTraces.get(m.id);
      if (existingTrace && existingTrace.length > 0) return { ...m, trace: existingTrace };
      if (m.role === "ROLE_AGENT") {
        const prevUser = idx > 0 && mapped[idx - 1]?.role === "ROLE_USER" ? mapped[idx - 1]!.id : undefined;
        const trimmed = m.text.trim();
        for (const [k, pending] of entry.pendingTraceByReplyText) {
          if (pending.text === trimmed && (!pending.afterUserId || !prevUser || pending.afterUserId === prevUser)) {
            entry.replyTraces.set(m.id, pending.trace);
            entry.pendingTraceByReplyText.delete(k);
            return { ...m, trace: pending.trace };
          }
        }
      }
      return m;
    });

    const activeId = entry.activeMessageId;
    if (activeId) {
      const activeLocal = entry.messages.find((m) => isActiveUserMessage(entry, m.id, activeId));
      let matchIdx = merged.findIndex((m) => isActiveUserMessage(entry, m.id, activeId));
      if (matchIdx < 0 && entry.activeAccepted && activeLocal) {
        const baseline = entry.activeBaselineIds;
        const expectedText = activeLocal.text.trim();
        matchIdx = merged.findIndex(
          (m) => m.role === "ROLE_USER" && (!baseline || !baseline.has(m.id)) && m.text.trim() === expectedText,
        );
      }
      if (matchIdx >= 0) {
        const matched = merged[matchIdx]!;
        entry.activeMatchedRemoteUserId = matched.id;
        if (activeLocal?.delivery === "sending" || activeLocal?.delivery === "working") {
          merged[matchIdx] = { ...matched, delivery: activeLocal.delivery };
        }
      } else if (activeLocal) {
        merged.push(activeLocal);
      }
    }

    const seen = new Set(merged.map((m) => m.id));
    for (const q of entry.queue) {
      if (seen.has(q.messageId)) continue;
      const existing = existingById.get(q.messageId);
      merged.push(existing ?? { id: q.messageId, role: "ROLE_USER", text: q.text, delivery: "queued" });
      seen.add(q.messageId);
    }
    entry.messages = merged;
  };

  const buildSnapshotFor = (pmId: string): PmChatSnapshot => {
    const entry = ensurePeerState(pmId);
    const working = !!entry.activeMessageId;
    const thread: PmThread = {
      id: `hub:${pmId}`,
      state: working ? "WORKING" : "COMPLETED",
      messages: entry.messages,
      cancelling: false,
      ...(working && entry.activeTrace?.length ? { trace: entry.activeTrace } : {}),
      ...(working && entry.partialReply ? { partialReply: entry.partialReply } : {}),
      ...(entry.queue.length > 0 ? { queuedCount: entry.queue.length } : {}),
    };
    const transportNotice = entry.transport ? `P2P ${entry.transport}` : "";
    const finalNotice = entry.notice || transportNotice;
    return {
      contacts: listAsPmContacts(),
      conversation: { contactId: `hub:${pmId}`, threads: [thread] },
      ...(finalNotice ? { notice: finalNotice } : {}),
    };
  };

  const emitChat = (pmId: string) => {
    options.onChatChanged?.(`hub:${pmId}`, buildSnapshotFor(pmId));
  };

  const drainPeerQueue = async (pmId: string): Promise<void> => {
    const entry = ensurePeerState(pmId);
    if (entry.workerRunning) return;
    entry.workerRunning = true;
    try {
      while (entry.queue.length > 0 && !closed) {
        const item = entry.queue.shift()!;
        beginActiveTurn(entry, item.messageId);
        entry.messages = entry.messages.map((m) =>
          m.id === item.messageId ? { ...m, delivery: "sending" as const } : m,
        );
        emitChat(pmId);
        try {
          let res = await callPeer<{
            messageId: string;
            taskId?: string;
            status: string;
            reply?: string;
            partialReply?: string;
            trace?: PmTraceItem[];
            error?: string;
          }>(pmId, "pm.send", { messageId: item.messageId, text: item.text });
          entry.transport = res.transport;
          if (res.result.taskId) entry.activeTaskId = res.result.taskId;
          if (res.result.status === "working" || res.result.status === "completed") entry.activeAccepted = true;
          if (res.result.trace) entry.activeTrace = res.result.trace;
          if (res.result.partialReply !== undefined) entry.partialReply = res.result.partialReply;
          if (res.result.status === "working") {
            entry.messages = entry.messages.map((m) =>
              isActiveUserMessage(entry, m.id, item.messageId) ? { ...m, delivery: "working" as const } : m,
            );
            emitChat(pmId);
          }
          const deadline = Date.now() + 600_000;
          while (res.result.status === "working" && Date.now() < deadline && !closed) {
            await new Promise((r) => setTimeout(r, 1_000));
            try {
              res = await callPeer(pmId, "pm.poll", { messageId: item.messageId });
              entry.transport = res.transport;
              entry.notice = "";
              if (res.result.taskId) entry.activeTaskId = res.result.taskId;
              if (res.result.trace) entry.activeTrace = res.result.trace;
              if (res.result.partialReply !== undefined) entry.partialReply = res.result.partialReply;
              emitChat(pmId);
            } catch {
              entry.notice = "Reconnecting…";
              emitChat(pmId);
            }
          }
          if (res.result.status === "completed") {
            completeOutboundTurn(entry, item.messageId, res.result.reply || "已完成。", res.result.trace);
          } else if (res.result.status === "failed") {
            failOutboundTurn(entry, item.messageId, res.result.error || "Remote PM failed to answer.");
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const transient = /offline|peer_offline|timeout|disconnected|reconnecting/i.test(msg);
          if (transient) {
            entry.queue.unshift(item);
            entry.notice = "Offline · queued (will send on reconnect)";
            entry.messages = entry.messages.map((m) =>
              isActiveUserMessage(entry, m.id, item.messageId) ? { ...m, delivery: "queued" as const } : m,
            );
            break;
          }
          failOutboundTurn(entry, item.messageId, msg);
        } finally {
          resetActiveTurn(entry);
          emitChat(pmId);
        }
      }
    } finally {
      entry.workerRunning = false;
    }
  };

  const chat = async (input: PmChatInput): Promise<PmChatSnapshot> => {
    const rawId = input.contactId ?? "";
    const pmId = rawId.startsWith("hub:") ? rawId.slice(4) : rawId;
    if (!pmId) return { contacts: listAsPmContacts() };

    const entry = ensurePeerState(pmId);

    if (input.op === "open" || input.op === "refresh") {
      try {
        const res = await callPeer<{ messages: Array<{ id: string; role: string; text: string }> }>(pmId, "pm.history", { limit: 40 });
        entry.transport = res.transport;
        entry.notice = "";
        const mapped = (res.result.messages ?? []).map((m) => ({
          id: m.id,
          text: m.text,
          role: (m.role === "user" ? "ROLE_USER" : "ROLE_AGENT") as "ROLE_USER" | "ROLE_AGENT",
        }));
        reconcileOutboundHistory(entry, mapped);
      } catch (err) {
        entry.notice = err instanceof Error ? err.message : String(err);
      }
    } else if (input.op === "send" && input.text) {
      const messageId = input.submission || randomUUID();
      if (!entry.messages.some((m) => m.id === messageId)) {
        const peerOnline = pms.find((p) => p.pmId === pmId)?.online !== false;
        const canSendNow = peerOnline && !entry.activeMessageId && entry.queue.length === 0;
        entry.messages = [
          ...entry.messages,
          { id: messageId, role: "ROLE_USER", text: input.text, delivery: canSendNow ? "sending" : "queued" },
        ];
        entry.notice = "";
        // Preserve synchronous completion behavior when the peer answers immediately (e.g. unit tests)
        // while keeping long-running turns non-blocking with live trace polling.
        if (canSendNow) {
          beginActiveTurn(entry, messageId);
          try {
            const res = await callPeer<{
              messageId: string;
              taskId?: string;
              status: string;
              reply?: string;
              partialReply?: string;
              trace?: PmTraceItem[];
              error?: string;
            }>(pmId, "pm.send", { messageId, text: input.text });
            entry.transport = res.transport;
            if (res.result.taskId) entry.activeTaskId = res.result.taskId;
            if (res.result.status === "working" || res.result.status === "completed") entry.activeAccepted = true;
            if (res.result.status === "completed") {
              completeOutboundTurn(entry, messageId, res.result.reply || "已完成。", res.result.trace);
              resetActiveTurn(entry);
            } else if (res.result.status === "failed") {
              failOutboundTurn(entry, messageId, res.result.error || "Remote PM failed to answer.");
              resetActiveTurn(entry);
            } else {
              if (res.result.trace) entry.activeTrace = res.result.trace;
              if (res.result.partialReply !== undefined) entry.partialReply = res.result.partialReply;
              entry.messages = entry.messages.map((m) =>
                isActiveUserMessage(entry, m.id, messageId) ? { ...m, delivery: "working" as const } : m,
              );
              void (async () => {
                let current = res;
                const deadline = Date.now() + 600_000;
                while (current.result.status === "working" && Date.now() < deadline && !closed) {
                  await new Promise((r) => setTimeout(r, 1_000));
                  try {
                    current = await callPeer(pmId, "pm.poll", { messageId });
                    entry.transport = current.transport;
                    entry.notice = "";
                    if (current.result.taskId) entry.activeTaskId = current.result.taskId;
                    if (current.result.trace) entry.activeTrace = current.result.trace;
                    if (current.result.partialReply !== undefined) entry.partialReply = current.result.partialReply;
                    emitChat(pmId);
                  } catch {
                    entry.notice = "Reconnecting…";
                    emitChat(pmId);
                  }
                }
                if (current.result.status === "completed") {
                  completeOutboundTurn(entry, messageId, current.result.reply || "已完成。", current.result.trace);
                } else if (current.result.status === "failed") {
                  failOutboundTurn(entry, messageId, current.result.error || "Remote PM failed to answer.");
                }
                resetActiveTurn(entry);
                emitChat(pmId);
                void drainPeerQueue(pmId);
              })();
            }
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const transient = /offline|peer_offline|timeout|disconnected|reconnecting/i.test(msg);
            if (transient) {
              entry.queue.unshift({ messageId, text: input.text });
              entry.notice = "Offline · queued (will send on reconnect)";
              entry.messages = entry.messages.map((m) =>
                isActiveUserMessage(entry, m.id, messageId) ? { ...m, delivery: "queued" as const } : m,
              );
            } else {
              failOutboundTurn(entry, messageId, msg);
            }
            resetActiveTurn(entry);
          }
        } else {
          entry.queue.push({ messageId, text: input.text });
          if (peerOnline) void drainPeerQueue(pmId);
        }
      }
    }

    return buildSnapshotFor(pmId);
  };

  const authenticate = async (op: "register" | "login", serverUrl: string | undefined, username: string, password: string): Promise<PmHubSnapshot> => {
    const normalized = normalizeHubUrl(serverUrl || DEFAULT_PM_HUB_URL);
    const res = await fetchJson<{ username: string; token: string }>(`${normalized}/api/v1/${op}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(withAppScope({ username: username.trim().toLowerCase(), password })),
    });
    stopTransport();
    state = { ...state, session: { serverUrl: normalized, username: res.username, token: res.token } };
    writeState(storeFile, state);
    connectWs();
    await waitConnected(5_000);
    await refreshPms().catch(() => undefined);
    return status();
  };

  const command = async (cmd: PmHubCommand): Promise<PmHubSnapshot> => {
    switch (cmd.op) {
      case "status":
        return status();
      case "refresh":
        return refreshPms();
      case "register":
        return authenticate("register", cmd.serverUrl, cmd.username, cmd.password);
      case "login":
        return authenticate("login", cmd.serverUrl, cmd.username, cmd.password);
      case "logout": {
        const current = state.session;
        if (current) {
          await fetchJson(`${current.serverUrl}/api/v1/logout`, {
            method: "POST",
            headers: { authorization: `Bearer ${current.token}` },
          }).catch(() => undefined);
        }
        stopTransport();
        pms = [];
        state = { ...state, session: null };
        writeState(storeFile, state);
        emit();
        return status();
      }
    }
  };

  if (options.autoConnect !== false && state.session) {
    connectWs();
  }

  return {
    status,
    command,
    refreshPms,
    syncLocalAgents,
    ensureConnected,
    listAsPmContacts,
    chat,
    close() {
      closed = true;
      stopTransport();
    },
  };
}
