import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createFlybotsPmHub } from "../src/main/pm-hub";
import { workspacePmChat } from "../src/main/pm-chat";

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
});
