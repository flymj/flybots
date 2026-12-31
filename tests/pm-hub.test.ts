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
      clientKind: "desktop",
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
      clientKind: "cli",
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
});
