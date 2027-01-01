import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createFlybotsPmHub } from "../src/main/pm-hub";
import { workspacePmChat } from "../src/main/pm-chat";
import { pmSnapshot } from "../src/mobile/plugin";
import { CHANNELS, parsers } from "../src/shared/ipc";

const AERIE_PM_HUB_CANDIDATES = [
  resolve(import.meta.dir, "../../../aerie/packages/pm-hub/src/index.ts"),
  resolve(import.meta.dir, "../../aerie/packages/pm-hub/src/index.ts"),
  "/Users/flymj/workspace/code-base/fly-family/aerie/packages/pm-hub/src/index.ts",
];
const aeriePmHubPath = AERIE_PM_HUB_CANDIDATES.find((p) => existsSync(p));
const GUS_PM_HUB_CANDIDATES = [
  resolve(import.meta.dir, "../../../../.worktrees/hub-4f5c/aerie/packages/pm-hub/src/index.ts"),
  "/Users/flymj/workspace/code-base/fly-family/.worktrees/hub-4f5c/aerie/packages/pm-hub/src/index.ts",
];
const gusPmHubPath = GUS_PM_HUB_CANDIDATES.find((p) => existsSync(p));

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

describe("Flybots Mac pm-hub interop with Aerie PM", () => {
  test.skipIf(!aeriePmHubPath)("discovers Aerie PM, fetches history and chats direct P2P + relay fallback", async () => {
    const {
      generateKeyPair,
      hubLogin,
      PmHubClient,
      startPmHubServer,
    } = await import(aeriePmHubPath!);

    const hub = startPmHubServer({ host: "127.0.0.1", port: 0, dbPath: ":memory:" });
    cleanups.push(() => hub.close());

    const dir = mkdtempSync(join(tmpdir(), "flybots-pm-hub-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const fb = createFlybotsPmHub({ home: dir, name: "My-Mac-Flybots", autoConnect: false });
    cleanups.push(() => fb.close());

    const snap = await fb.command({
      op: "register",
      serverUrl: hub.origin,
      username: "alice",
      password: "password123",
    });
    expect(snap.loggedIn).toBe(true);
    expect(snap.username).toBe("alice");

    // 1. Direct-capable Aerie PM
    const directAuth = await hubLogin(hub.origin, "alice", "password123");
    const directAerie = new PmHubClient({
      serverUrl: hub.origin,
      username: directAuth.username,
      token: directAuth.token,
      identity: { pmId: "pm_aerie_direct", ...generateKeyPair() },
      name: "Aerie-Direct",
      clientKind: "flybots",
      onRpc: async (method: string, params: Record<string, unknown>) => {
        if (method === "pm.history") return { messages: [{ id: "h1", role: "assistant", text: "Direct history", createdAt: 1 }] };
        if (method === "pm.send") return { messageId: params.messageId, status: "completed", reply: `Direct: ${params.text}` };
        return {};
      },
    });
    cleanups.push(() => directAerie.close());
    await directAerie.waitConnected();

    // 2. Relay-only Aerie PM (simulates NAT blocking direct TCP)
    const relayAuth = await hubLogin(hub.origin, "alice", "password123");
    const relayAerie = new PmHubClient({
      serverUrl: hub.origin,
      username: relayAuth.username,
      token: relayAuth.token,
      identity: { pmId: "pm_aerie_relay", ...generateKeyPair() },
      name: "Aerie-Relay",
      clientKind: "flybots",
      disableDirectListener: true,
      onRpc: async (method: string, params: Record<string, unknown>) => {
        if (method === "pm.history") return { messages: [{ id: "r1", role: "assistant", text: "Relay history", createdAt: 1 }] };
        if (method === "pm.send") return { messageId: params.messageId, status: "completed", reply: `Relay: ${params.text}` };
        return {};
      },
    });
    cleanups.push(() => relayAerie.close());
    await relayAerie.waitConnected();

    const deadline = Date.now() + 2_000;
    while (fb.listAsPmContacts().length < 2 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(fb.listAsPmContacts().map((c) => c.id).sort()).toEqual(["hub:pm_aerie_direct", "hub:pm_aerie_relay"]);

    const directOpen = await workspacePmChat(undefined, { op: "open", contactId: "hub:pm_aerie_direct" }, fb);
    expect(directOpen.notice).toBe("P2P direct");
    expect(directOpen.conversation?.threads[0]?.messages[0]?.text).toBe("Direct history");

    const directSend = await workspacePmChat(
      undefined,
      { op: "send", contactId: "hub:pm_aerie_direct", text: "hi direct", submission: "s1" },
      fb,
    );
    expect(directSend.notice).toBe("P2P direct");
    expect(directSend.conversation?.threads[0]?.messages.at(-1)?.text).toBe("Direct: hi direct");

    const relaySend = await workspacePmChat(
      undefined,
      { op: "send", contactId: "hub:pm_aerie_relay", text: "hi relay", submission: "s2" },
      fb,
    );
    expect(relaySend.notice).toBe("P2P relay");
    expect(relaySend.conversation?.threads[0]?.messages.at(-1)?.text).toBe("Relay: hi relay");

    const loggedOut = await fb.command({ op: "logout" });
    expect(loggedOut.loggedIn).toBe(false);
    expect(fb.listAsPmContacts()).toEqual([]);
  });

  test.skipIf(!aeriePmHubPath)("supports non-blocking startLocalAgentRun/pollLocalAgentRun trace, offline queue state, and pmSnapshot whitelisting", async () => {
    const {
      generateKeyPair,
      hubLogin,
      PmHubClient,
      startPmHubServer,
    } = await import(aeriePmHubPath!);

    const hub = startPmHubServer({ host: "127.0.0.1", port: 0, dbPath: ":memory:", disconnectGraceMs: 5_000 });
    cleanups.push(() => hub.close());

    const dir = mkdtempSync(join(tmpdir(), "flybots-pm-hub-trace-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    let done = false;
    const fb = createFlybotsPmHub({
      home: dir,
      name: "Trace-Mac",
      autoConnect: false,
      startLocalAgentRun: async () => ({ taskId: "task_1" }),
      pollLocalAgentRun: async () => done
        ? {
          status: "completed",
          reply: "All done",
          trace: [{ id: "t1", kind: "tool", label: "read_file", detail: "index.ts", status: "done", at: 10 }],
        }
        : {
          status: "working",
          partialReply: "Reading…",
          trace: [{ id: "t1", kind: "tool", label: "read_file", detail: "index.ts", status: "running", at: 10 }],
        },
    });
    cleanups.push(() => fb.close());

    await fb.command({ op: "register", serverUrl: hub.origin, username: "dana", password: "password123" });
    const peerAuth = await hubLogin(hub.origin, "dana", "password123");
    const peer = new PmHubClient({
      serverUrl: hub.origin,
      username: peerAuth.username,
      token: peerAuth.token,
      identity: { pmId: "pm_dana_phone", ...generateKeyPair() },
      name: "Dana-Phone",
      clientKind: "flybots",
      disableDirectListener: true,
    });
    cleanups.push(() => peer.close());
    await peer.waitConnected();

    const deadline = Date.now() + 2_000;
    while (!peer.status().pms.some((p: { pmId: string }) => p.pmId === fb.status().selfPmId) && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }

    const sent = await peer.sendToPeer(fb.status().selfPmId, "check index", "msg_trace_1");
    expect(sent.result.status).toBe("working");
    expect(sent.result.partialReply).toBe("Reading…");
    expect(sent.result.trace?.[0]?.label).toBe("read_file");

    done = true;
    const polled = await peer.pollPeer(fb.status().selfPmId, "msg_trace_1");
    expect(polled.result.status).toBe("completed");
    expect(polled.result.reply).toBe("All done");
    expect(polled.result.trace?.[0]?.status).toBe("done");

    // Verify ensureConnected() keeps healthy connection alive.
    fb.ensureConnected();
    expect(fb.status().connected).toBe(true);

    // Verify pmSnapshot() preserves trace, delivery, online, partialReply, and queuedCount.
    const clean = pmSnapshot({
      contacts: [{ id: "hub:p1", name: "Mac", fingerprint: "p1", state: "active", status: "Offline · messages will queue", online: false }],
      conversation: {
        contactId: "hub:p1",
        threads: [{
          id: "hub:p1",
          state: "WORKING",
          cancelling: false,
          queuedCount: 2,
          partialReply: "Halfway…",
          trace: [{ id: "t1", kind: "tool", label: "bash", detail: "ls", status: "running", at: 1 }],
          messages: [{ id: "u1", role: "ROLE_USER", text: "hi", delivery: "queued", trace: [{ id: "t0", kind: "status", label: "Queued", status: "running" }] }],
        }],
      },
    });
    expect(clean.contacts[0]?.online).toBe(false);
    expect(clean.conversation?.threads[0]?.queuedCount).toBe(2);
    expect(clean.conversation?.threads[0]?.partialReply).toBe("Halfway…");
    expect(clean.conversation?.threads[0]?.trace?.[0]?.detail).toBe("ls");
    expect(clean.conversation?.threads[0]?.messages[0]?.delivery).toBe("queued");
  });

  test("validates hub: contact IDs in pmHubChat and a2aShellPmChat", () => {
    for (const channel of [CHANNELS.pmHubChat, CHANNELS.a2aShellPmChat] as const) {
      expect(parsers[channel]({ op: "open", contactId: "hub:pm_abc::agent_1" })).toEqual({
        op: "open",
        contactId: "hub:pm_abc::agent_1",
      });
      expect(parsers[channel]({ op: "send", contactId: "hub:pm_abc::agent_1", submission: "sub_1", text: "hi" })).toEqual({
        op: "send",
        contactId: "hub:pm_abc::agent_1",
        submission: "sub_1",
        text: "hi",
      });
      expect(() => parsers[channel]({ op: "open", contactId: "../other" })).toThrow();
      expect(() => parsers[channel]({ op: "open", contactId: "hub:../evil" })).toThrow();
    }
  });

  test.skipIf(!aeriePmHubPath)("fails closed against non-flybots peers on a legacy hub that still broadcasts them", async () => {
    const { generateKeyPair, hubLogin, PmHubClient, startPmHubServer } = await import(aeriePmHubPath!);

    const hub = startPmHubServer({
      host: "127.0.0.1",
      port: 0,
      dbPath: ":memory:",
    });
    cleanups.push(() => hub.close());

    const dir = mkdtempSync(join(tmpdir(), "flybots-pm-scope-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const fb = createFlybotsPmHub({ home: dir, name: "Scope-Mac", autoConnect: false });
    cleanups.push(() => fb.close());

    await fb.command({ op: "register", serverUrl: hub.origin, username: "carol", password: "password123" });

    const auth = await hubLogin(hub.origin, "carol", "password123");
    const aerieDesktop = new PmHubClient({
      serverUrl: hub.origin,
      username: auth.username,
      token: auth.token,
      identity: { pmId: "pm_aerie_scope", ...generateKeyPair() },
      name: "Aerie-Desktop",
      clientKind: "desktop",
      disableDirectListener: true,
    });
    cleanups.push(() => aerieDesktop.close());
    await aerieDesktop.waitConnected();

    const phoneAuth = await hubLogin(hub.origin, "carol", "password123");
    const flybotsPhone = new PmHubClient({
      serverUrl: hub.origin,
      username: phoneAuth.username,
      token: phoneAuth.token,
      identity: { pmId: "pm_flybots_scope", ...generateKeyPair() },
      name: "Flybots-Phone",
      clientKind: "flybots",
      disableDirectListener: true,
    });
    cleanups.push(() => flybotsPhone.close());
    await flybotsPhone.waitConnected();

    const deadline = Date.now() + 2_000;
    while (!fb.status().pms.some((p) => p.pmId === "pm_flybots_scope") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    await fb.refreshPms();

    const ids = fb.status().pms.map((p) => p.pmId);
    expect(ids).toContain("pm_flybots_scope");
    expect(ids).not.toContain("pm_aerie_scope");
    expect(fb.listAsPmContacts().map((c) => c.id)).toEqual(["hub:pm_flybots_scope"]);

    const restPms = await fetch(`${hub.origin}/api/v1/pms`, { headers: { authorization: `Bearer ${auth.token}` } });
    const restBody = await restPms.json() as { pms: Array<{ pmId: string }> };
    expect(restBody.pms.map((p) => p.pmId)).toContain("pm_aerie_scope");
  });

  test("declares appScope in auth bodies and WS frames only; bearer REST calls stay header-free", async () => {
    const restCalls: Array<{ path: string; headerScope: string | null; bodyScope?: unknown }> = [];
    const wsFrames: Array<Record<string, unknown>> = [];
    const sockets = new Set<{ send: (data: string) => void }>();
    const selfPmId = "pm_capture_self";
    const peer = {
      pmId: "pm_capture_peer",
      username: "eve",
      name: "Eve-Phone",
      clientKind: "flybots",
      hostname: "iphone.local",
      publicKey: "pk",
      endpoints: [],
      online: true,
      updatedAt: 1,
    };
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === "/api/v1/ws") {
          if (srv.upgrade(req)) return undefined;
          return new Response("upgrade failed", { status: 400 });
        }
        const body = req.method === "POST" ? await req.json().catch(() => ({})) as Record<string, unknown> : {};
        restCalls.push({ path: url.pathname, headerScope: req.headers.get("appScope"), bodyScope: body.appScope });
        if (url.pathname === "/api/v1/register" || url.pathname === "/api/v1/login") {
          return Response.json({ username: "eve", token: "tok_capture" });
        }
        if (url.pathname === "/api/v1/pms") return Response.json({ pms: [peer] });
        return Response.json({ ok: true });
      },
      websocket: {
        open(ws) { sockets.add(ws); },
        close(ws) { sockets.delete(ws); },
        message(ws, raw) {
          const frame = JSON.parse(String(raw)) as Record<string, unknown>;
          wsFrames.push(frame);
          if (frame.type === "auth") {
            ws.send(JSON.stringify({ type: "authed", pms: [peer] }));
          }
        },
      },
    });
    cleanups.push(() => server.stop(true));

    const dir = mkdtempSync(join(tmpdir(), "flybots-pm-capture-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const fb = createFlybotsPmHub({ home: dir, name: "Capture-Mac", autoConnect: false, disableDirectListener: true });
    cleanups.push(() => fb.close());

    await fb.command({ op: "register", serverUrl: `http://127.0.0.1:${server.port}`, username: "eve", password: "password123" });
    const deadline = Date.now() + 2_000;
    while (!wsFrames.some((f) => f.type === "sync_pms") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    fb.ensureConnected();
    const snapshotWhileConnected = fb.status();
    expect(snapshotWhileConnected.pms.map((p) => p.pmId)).toEqual(["pm_capture_peer"]);
    await fb.command({ op: "logout" });

    expect(restCalls.length).toBeGreaterThan(0);
    for (const call of restCalls) expect(call.headerScope).toBeNull();
    expect(restCalls.find((c) => c.path === "/api/v1/register")?.bodyScope).toBe("flybots");
    expect(restCalls.some((c) => c.path === "/api/v1/logout")).toBe(true);

    expect(wsFrames.length).toBeGreaterThan(0);
    for (const frame of wsFrames) expect(frame.appScope).toBe("flybots");
    for (const type of ["auth", "register_pm", "sync_pms", "ping"]) {
      expect(wsFrames.some((f) => f.type === type)).toBe(true);
    }
  });

  test("surfaces scope_mismatch from a token-scoped hub without reconnect loops", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, srv) {
        const url = new URL(req.url);
        if (url.pathname === "/api/v1/ws") {
          if (srv.upgrade(req)) return undefined;
          return new Response("upgrade failed", { status: 400 });
        }
        if (url.pathname === "/api/v1/login" || url.pathname === "/api/v1/register") {
          return Response.json({ username: "eve", token: "tok_capture", appScope: "aerie" });
        }
        return Response.json({ ok: true, pms: [] });
      },
      websocket: {
        message(ws, raw) {
          const frame = JSON.parse(String(raw)) as Record<string, unknown>;
          if (frame.type === "auth") {
            ws.send(JSON.stringify({ type: "error", code: "scope_mismatch" }));
            ws.close(4002, "scope_mismatch");
          }
        },
      },
    });
    cleanups.push(() => server.stop(true));

    const dir = mkdtempSync(join(tmpdir(), "flybots-pm-scope-mismatch-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const fb = createFlybotsPmHub({ home: dir, name: "Mismatch-Mac", autoConnect: false, disableDirectListener: true });
    cleanups.push(() => fb.close());

    await fb.command({ op: "login", serverUrl: `http://127.0.0.1:${server.port}`, username: "eve", password: "password123" });
    const deadline = Date.now() + 2_000;
    while (!fb.status().error?.includes("scope") && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(fb.status().error).toContain("scope");
    expect(fb.status().connected).toBe(false);
    await new Promise((r) => setTimeout(r, 1_200));
    expect(fb.status().connected).toBe(false);
  }, 15_000);

  test.skipIf(!gusPmHubPath)("interops with Gus's token-scoped hub: flybots peers see each other, aerie peers stay invisible", async () => {
    const { generateKeyPair, generateToken, PmHubClient, startPmHubServer } = await import(gusPmHubPath!);
    const hub = startPmHubServer({ host: "127.0.0.1", port: 0, dbPath: ":memory:" });
    cleanups.push(() => hub.close());

    const dir = mkdtempSync(join(tmpdir(), "flybots-pm-gus-mac-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const mac = createFlybotsPmHub({ home: dir, name: "Gus-Mac", autoConnect: false, disableDirectListener: true });
    cleanups.push(() => mac.close());
    await mac.command({ op: "register", serverUrl: hub.origin, username: "gusinterop", password: "password123" });

    const loginWithScope = async (appScope: string) => {
      const res = await fetch(`${hub.origin}/api/v1/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ username: "gusinterop", password: "password123", appScope }),
      });
      expect(res.status).toBe(200);
      return await res.json() as { username: string; token: string; appScope: string };
    };

    const phoneAuth = await loginWithScope("flybots");
    expect(phoneAuth.appScope).toBe("flybots");
    const phoneSocket = new WebSocket(`ws://127.0.0.1:${hub.port}/api/v1/ws`);
    cleanups.push(() => phoneSocket.close());
    await new Promise<void>((resolve, reject) => {
      phoneSocket.addEventListener("open", () => resolve());
      phoneSocket.addEventListener("error", () => reject(new Error("phone ws failed")));
    });
    const phoneFrames: Array<Record<string, unknown>> = [];
    let phonePms: Array<{ pmId: string; appScope?: string }> = [];
    phoneSocket.addEventListener("message", (event) => {
      const frame = JSON.parse(String(event.data)) as Record<string, unknown>;
      phoneFrames.push(frame);
      if (frame.type === "authed" || frame.type === "pms") {
        phonePms = (frame.pms as Array<{ pmId: string; appScope?: string }>) ?? [];
      }
    });
    phoneSocket.send(JSON.stringify({ type: "auth", token: phoneAuth.token, appScope: "flybots" }));
    phoneSocket.send(JSON.stringify({
      type: "register_pm",
      appScope: "flybots",
      pmId: "pm_gus_phone",
      name: "Gus-Phone",
      clientKind: "flybots",
      hostname: "iphone.local",
      publicKey: generateKeyPair().publicKey,
      endpoints: [],
    }));

    const aerieAuth = await loginWithScope("aerie");
    expect(aerieAuth.appScope).toBe("aerie");
    const aeriePeer = new PmHubClient({
      serverUrl: hub.origin,
      username: aerieAuth.username,
      token: aerieAuth.token,
      identity: { pmId: "pm_gus_aerie", ...generateKeyPair() },
      name: "Gus-Aerie",
      clientKind: "desktop",
      disableDirectListener: true,
      onRpc: async () => ({}),
    });
    cleanups.push(() => aeriePeer.close());
    await aeriePeer.waitConnected();

    const deadline = Date.now() + 3_000;
    while (
      (!mac.status().pms.some((p) => p.pmId === "pm_gus_phone")
        || !phonePms.some((p) => p.pmId === mac.status().selfPmId))
      && Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(phoneFrames.some((f) => f.type === "authed")).toBe(true);
    expect(mac.status().pms.map((p) => p.pmId)).toContain("pm_gus_phone");
    expect(phonePms.map((p) => p.pmId)).toContain(mac.status().selfPmId);
    expect(mac.status().pms.map((p) => p.pmId)).not.toContain("pm_gus_aerie");
    expect(phonePms.map((p) => p.pmId)).not.toContain("pm_gus_aerie");
    expect(aeriePeer.status().pms.map((p: { pmId: string }) => p.pmId)).not.toContain("pm_gus_phone");
    expect(aeriePeer.status().pms.map((p: { pmId: string }) => p.pmId)).not.toContain(mac.status().selfPmId);

    await mac.refreshPms();
    expect(mac.status().pms.map((p) => p.pmId)).toContain("pm_gus_phone");
    expect(mac.status().pms.map((p) => p.pmId)).not.toContain("pm_gus_aerie");
    for (const p of mac.status().pms) expect(p.appScope).toBe("flybots");
    for (const p of phonePms) expect(p.appScope).toBe("flybots");
    expect(phoneFrames.some((f) => f.type === "error")).toBe(false);
  }, 15_000);

  test.skipIf(!aeriePmHubPath)("maps local VoxLoom taskId history rows back to client messageId and deduplicates refresh against server-generated IDs", async () => {
    const {
      generateKeyPair,
      hubLogin,
      PmHubClient,
      startPmHubServer,
    } = await import(aeriePmHubPath!);

    const hub = startPmHubServer({ host: "127.0.0.1", port: 0, dbPath: ":memory:" });
    cleanups.push(() => hub.close());

    const macDir = mkdtempSync(join(tmpdir(), "flybots-pm-hub-mac-"));
    cleanups.push(() => rmSync(macDir, { recursive: true, force: true }));

    // 1. Server side (Mac): startLocalAgentRun returns a VoxLoom taskId ("run_999")
    // while readLocalAgentHistory emits `${taskId}:u` / `${taskId}:a`.
    let macDone = false;
    let macStarts = 0;
    const mac = createFlybotsPmHub({
      home: macDir,
      name: "Mac-Canonical",
      autoConnect: false,
      startLocalAgentRun: async () => {
        macStarts += 1;
        return { taskId: `run_${macStarts}` };
      },
      pollLocalAgentRun: async () => macDone
        ? {
          status: "completed",
          reply: "Mac reply",
          trace: [{ id: "t1", kind: "tool", label: "search", status: "done", at: 20 }],
        }
        : {
          status: "working",
          partialReply: "Thinking…",
          trace: [{ id: "t1", kind: "tool", label: "search", status: "running", at: 10 }],
        },
      readLocalAgentHistory: async () => macStarts === 0
        ? []
        : [
          { id: "run_1:u", role: "user", text: "你好", createdAt: 10 },
          ...(macDone ? [{ id: "run_1:a", role: "assistant" as const, text: "Mac reply", createdAt: 20 }] : []),
        ],
    });
    cleanups.push(() => mac.close());
    await mac.command({ op: "register", serverUrl: hub.origin, username: "bob", password: "password123" });

    // 2. Peer side: simulate an older Mac / Aerie peer whose pm.history returns
    // server-generated IDs ("srv_1:u", "srv_1:a") that differ from client submission UUIDs.
    const peerAuth = await hubLogin(hub.origin, "bob", "password123");
    let remoteTurn = 0;
    let remoteCompleted = false;
    const remoteHistory: Array<{ id: string; role: "user" | "assistant"; text: string; createdAt: number }> = [];
    const peer = new PmHubClient({
      serverUrl: hub.origin,
      username: peerAuth.username,
      token: peerAuth.token,
      identity: { pmId: "pm_bob_remote", ...generateKeyPair() },
      name: "Remote-Server-Ids",
      clientKind: "flybots",
      disableDirectListener: true,
      onRpc: async (method: string, params: Record<string, unknown>) => {
        if (method === "pm.history") return { messages: [...remoteHistory] };
        if (method === "pm.send") {
          remoteTurn += 1;
          remoteCompleted = false;
          remoteHistory.push({ id: `srv_${remoteTurn}:u`, role: "user", text: String(params.text ?? ""), createdAt: remoteTurn * 10 });
          return { messageId: params.messageId, status: "working", trace: [{ id: "s1", kind: "status", label: "Running", status: "running", at: 1 }] };
        }
        if (method === "pm.poll") {
          if (!remoteCompleted) {
            return { messageId: params.messageId, status: "working", trace: [{ id: "s1", kind: "status", label: "Running", status: "running", at: 1 }] };
          }
          return {
            messageId: params.messageId,
            status: "completed",
            reply: `Reply ${remoteTurn}`,
            trace: [{ id: "s1", kind: "status", label: "Running", status: "done", at: 2 }],
          };
        }
        return {};
      },
    });
    cleanups.push(() => peer.close());
    await peer.waitConnected();

    const deadline = Date.now() + 2_000;
    while (
      (!peer.status().pms.some((p: { pmId: string }) => p.pmId === mac.status().selfPmId)
        || !mac.listAsPmContacts().some((c) => c.id === "hub:pm_bob_remote"))
      && Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 20));
    }

    // Verify Mac server canonicalizes `run_1:u` -> `client_sub_1` and `run_1:a` -> `client_sub_1:a`.
    const sentToMac = await peer.sendToPeer(mac.status().selfPmId, "你好", "client_sub_1");
    expect(sentToMac.result.status).toBe("working");
    expect((sentToMac.result as Record<string, unknown>).taskId).toBe("run_1");
    const histWhileWorking = await peer.fetchPeerHistory(mac.status().selfPmId, 40);
    expect(histWhileWorking.result.messages.map((m: { id: string }) => m.id)).toEqual(["client_sub_1"]);

    macDone = true;
    await peer.pollPeer(mac.status().selfPmId, "client_sub_1");
    const histAfterDone = await peer.fetchPeerHistory(mac.status().selfPmId, 40);
    expect(histAfterDone.result.messages.map((m: { id: string }) => m.id)).toEqual(["client_sub_1", "client_sub_1:a"]);

    // Verify client-side deduplication even when remote peer emits server-only IDs (`srv_1:u` / `srv_1:a`).
    const sendSnap = await mac.chat({ op: "send", contactId: "hub:pm_bob_remote", text: "继续", submission: "sub_turn_1" });
    expect(sendSnap.conversation?.threads[0]?.messages.filter((m) => m.role === "ROLE_USER")).toHaveLength(1);

    // Refresh while working: must NOT show both `srv_1:u` and `sub_turn_1`.
    const midRefresh = await mac.chat({ op: "refresh", contactId: "hub:pm_bob_remote" });
    expect(midRefresh.conversation?.threads[0]?.messages.filter((m) => m.role === "ROLE_USER")).toHaveLength(1);

    // Remote completes and history already includes `srv_1:a` BEFORE poll completes.
    remoteCompleted = true;
    remoteHistory.push({ id: "srv_1:a", role: "assistant", text: "Reply 1", createdAt: 15 });
    const prePollRefresh = await mac.chat({ op: "refresh", contactId: "hub:pm_bob_remote" });
    expect(prePollRefresh.conversation?.threads[0]?.messages.filter((m) => m.role === "ROLE_USER")).toHaveLength(1);

    // Wait for mac's background poll loop to settle.
    const pollDeadline = Date.now() + 3_000;
    while (Date.now() < pollDeadline) {
      const check = await mac.chat({ op: "refresh", contactId: "hub:pm_bob_remote" });
      if (check.conversation?.threads[0]?.state === "COMPLETED") break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const finalSnap = await mac.chat({ op: "refresh", contactId: "hub:pm_bob_remote" });
    const finalMsgs = finalSnap.conversation?.threads[0]?.messages ?? [];
    expect(finalMsgs.filter((m) => m.role === "ROLE_USER")).toHaveLength(1);
    expect(finalMsgs.filter((m) => m.role === "ROLE_AGENT")).toHaveLength(1);
    expect(finalMsgs.find((m) => m.role === "ROLE_AGENT")?.trace?.[0]?.label).toBe("Running");

    // Sending the exact same text ("继续") a second time must keep 2 user messages (never over-dedup).
    const secondSend = await mac.chat({ op: "send", contactId: "hub:pm_bob_remote", text: "继续", submission: "sub_turn_2" });
    expect(secondSend.conversation?.threads[0]?.messages.filter((m) => m.role === "ROLE_USER")).toHaveLength(2);
    const secondMidRefresh = await mac.chat({ op: "refresh", contactId: "hub:pm_bob_remote" });
    expect(secondMidRefresh.conversation?.threads[0]?.messages.filter((m) => m.role === "ROLE_USER")).toHaveLength(2);
  });
});
