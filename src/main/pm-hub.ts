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
import type { PmChatInput, PmChatSnapshot, PmContact, PmThread } from "../qca-ui/pm-chat-model.ts";
import {
  DEFAULT_PM_HUB_URL,
  type PmHubCommand,
  type PmHubPeerEntry,
  type PmHubSnapshot,
  type PmHubTransport,
} from "../shared/pm-hub-types.ts";

export { DEFAULT_PM_HUB_URL, type PmHubCommand, type PmHubPeerEntry, type PmHubSnapshot, type PmHubTransport };
const HKDF_INFO = Buffer.from("aerie.pm-hub.v1", "utf8");
const HKDF_SALT = Buffer.alloc(32, 0);
const MAX_BODY_BYTES = 512 * 1024;
const DIRECT_TIMEOUT_MS = 2_500;
const RELAY_TIMEOUT_MS = 30_000;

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
    const res = await fetch(url, { ...init, signal: controller.signal });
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

export interface FlybotsPmHubOptions {
  home: string;
  name?: string;
  disableDirectListener?: boolean;
  autoConnect?: boolean;
  listLocalAgents?: () => Promise<LocalHubAgent[]>;
  runLocalAgent?: (input: { agentId?: string; message: string }) => Promise<string>;
  readLocalAgentHistory?: (input: { agentId?: string; limit: number }) => Promise<Array<{ id: string; role: "user" | "assistant"; text: string; createdAt: number }>>;
  onChanged?: (snapshot: PmHubSnapshot) => void;
}

interface RemoteJobRecord {
  messageId: string;
  status: "working" | "completed" | "failed";
  reply?: string;
  error?: string;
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
  let pms: PmHubPeerEntry[] = [];
  let primaryPmId = identity.pmId;
  let selfPmIds = new Set<string>([identity.pmId]);
  const selfNamesByPmId = new Map<string, string>([[identity.pmId, selfName]]);
  const incomingJobs = new Map<string, RemoteJobRecord>();
  const localHistory = new Map<string, Array<{ id: string; role: "user" | "assistant"; text: string; createdAt: number }>>();
  const pendingRelays = new Map<string, { resolve: (b: EncryptedBox) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const threadsByPeer = new Map<string, { messages: PmThread["messages"]; transport?: PmHubTransport }>();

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
            rows = await options.readLocalAgentHistory({ ...(agentId ? { agentId } : {}), limit });
          } catch {
            // Fall back to cached local history.
          }
        }
        responsePayload = { ok: true, result: { messages: rows.slice(-limit) } };
      } else if (method === "pm.poll") {
        const messageId = typeof params.messageId === "string" ? params.messageId : "";
        const job = incomingJobs.get(`${resolvedTarget}::${messageId}`);
        responsePayload = job
          ? { ok: true, result: job }
          : { ok: false, error: "Message not found." };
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
            responsePayload = { ok: true, result: existing };
          } else if (!options.runLocalAgent) {
            const failedJob: RemoteJobRecord = { messageId, status: "failed", error: "Local agent execution is not configured on this Mac." };
            incomingJobs.set(jobKey, failedJob);
            responsePayload = { ok: true, result: failedJob };
          } else {
            const job: RemoteJobRecord = { messageId, status: "working" };
            incomingJobs.set(jobKey, job);
            const history = localHistory.get(resolvedTarget) ?? [];
            history.push({ id: messageId, role: "user", text, createdAt: Date.now() });
            try {
              const reply = await options.runLocalAgent({ ...(agentId ? { agentId } : {}), message: text });
              job.status = "completed";
              job.reply = reply;
              history.push({ id: `${messageId}:a`, role: "assistant", text: reply, createdAt: Date.now() });
              if (history.length > 80) history.splice(0, history.length - 80);
              localHistory.set(resolvedTarget, history);
            } catch (err) {
              job.status = "failed";
              job.error = err instanceof Error ? err.message : String(err);
              localHistory.set(resolvedTarget, history);
            }
            responsePayload = { ok: true, result: job };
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
      ws.send(JSON.stringify({ type: "sync_pms", pms: entries }));
    } catch {
      // Ignore closing socket.
    }
  };

  const stopTransport = () => {
    connected = false;
    primaryPmId = identity.pmId;
    if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null; }
    if (syncTimer) { clearInterval(syncTimer); syncTimer = null; }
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
            ws.send(JSON.stringify({ type: "update_links", endpoints: directEndpoints, directPort }));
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
      socket.send(JSON.stringify({ type: "auth", token: session.token }));
    });
    socket.addEventListener("message", (event) => {
      if (closed || ws !== socket) return;
      let msg: Record<string, unknown>;
      try {
        const parsed = JSON.parse(String(event.data));
        if (!parsed || typeof parsed !== "object") return;
        msg = parsed as Record<string, unknown>;
      } catch { return; }

      if (msg.type === "authed") {
        connected = true;
        reconnectAttempt = 0;
        lastError = undefined;
        if (Array.isArray(msg.pms)) pms = msg.pms as PmHubPeerEntry[];
        try {
          socket.send(JSON.stringify({
            type: "register_pm",
            pmId: identity.pmId,
            name: selfName,
            clientKind: "flybots",
            hostname: osHostname(),
            publicKey: identity.publicKey,
            endpoints: directEndpoints,
            ...(directPort ? { directPort } : {}),
          }));
        } catch {
          // Ignore closing socket.
        }
        void syncLocalAgents();
        if (!syncTimer) {
          syncTimer = setInterval(() => { void syncLocalAgents(); }, 30_000);
          syncTimer.unref?.();
        }
        emit();
        return;
      }
      if (msg.type === "pms" && Array.isArray(msg.pms)) {
        pms = msg.pms as PmHubPeerEntry[];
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
            socket.send(JSON.stringify({ type: "relay_reply", reqId, toPmId: fromPmId, box: replyBox }));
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
      }
    });
    socket.addEventListener("close", (event) => {
      if (ws === socket) ws = null;
      connected = false;
      if (event.code === 4001 || event.code === 4002) {
        lastError = "Session expired. Please sign in again.";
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
    pms = res.pms;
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
      ws!.send(JSON.stringify({ type: "relay", reqId, toPmId: target!.pmId, box }));
    });
    const opened = openBox<{ ok: boolean; result?: T; error?: string }>(identity.privateKey, identity.publicKey, replyBox);
    if (!opened.ok) throw new Error(opened.error || "Remote PM rejected request.");
    return { transport: "relay", result: opened.result as T };
  };

  const listAsPmContacts = (): PmContact[] => {
    if (!state.session) return [];
    return pms
      .filter((p) => !isSelfPmId(p.pmId))
      .map((p): PmContact => ({
        id: `hub:${p.pmId}`,
        name: p.name,
        fingerprint: p.pmId,
        state: p.online ? "active" : "revoked",
        status: `${p.clientKind} · ${p.hostname} · P2P`,
      }));
  };

  const chat = async (input: PmChatInput): Promise<PmChatSnapshot> => {
    const rawId = input.contactId ?? "";
    const pmId = rawId.startsWith("hub:") ? rawId.slice(4) : rawId;
    const contacts = listAsPmContacts();
    if (!pmId) return { contacts };

    const entry = threadsByPeer.get(pmId) ?? { messages: [] };
    threadsByPeer.set(pmId, entry);

    let notice = "";
    if (input.op === "open" || input.op === "refresh") {
      try {
        const res = await callPeer<{ messages: Array<{ id: string; role: string; text: string }> }>(pmId, "pm.history", { limit: 40 });
        entry.transport = res.transport;
        entry.messages = (res.result.messages ?? []).map((m) => ({
          id: m.id,
          text: m.text,
          role: m.role === "user" ? "ROLE_USER" : "ROLE_AGENT",
        }));
      } catch (err) {
        notice = err instanceof Error ? err.message : String(err);
      }
    } else if (input.op === "send" && input.text) {
      const messageId = input.submission || randomUUID();
      entry.messages = [...entry.messages, { id: messageId, role: "ROLE_USER", text: input.text }];
      try {
        let res = await callPeer<{ messageId: string; status: string; reply?: string; error?: string }>(
          pmId,
          "pm.send",
          { messageId, text: input.text },
        );
        entry.transport = res.transport;
        const deadline = Date.now() + 60_000;
        while (res.result.status === "working" && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 800));
          res = await callPeer(pmId, "pm.poll", { messageId });
          entry.transport = res.transport;
        }
        if (res.result.reply) {
          entry.messages = [...entry.messages, { id: `${messageId}:a`, role: "ROLE_AGENT", text: res.result.reply }];
        } else if (res.result.error) {
          notice = res.result.error;
        }
      } catch (err) {
        notice = err instanceof Error ? err.message : String(err);
      }
    }

    const thread: PmThread = {
      id: `hub:${pmId}`,
      state: "COMPLETED",
      messages: entry.messages,
      cancelling: false,
    };
    const transportNotice = entry.transport ? `P2P ${entry.transport}` : "";
    return {
      contacts,
      conversation: { contactId: `hub:${pmId}`, threads: [thread] },
      ...(notice || transportNotice ? { notice: notice || transportNotice } : {}),
    };
  };

  const authenticate = async (op: "register" | "login", serverUrl: string | undefined, username: string, password: string): Promise<PmHubSnapshot> => {
    const normalized = normalizeHubUrl(serverUrl || DEFAULT_PM_HUB_URL);
    const res = await fetchJson<{ username: string; token: string }>(`${normalized}/api/v1/${op}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username: username.trim().toLowerCase(), password }),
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
    listAsPmContacts,
    chat,
    close() {
      closed = true;
      stopTransport();
    },
  };
}
