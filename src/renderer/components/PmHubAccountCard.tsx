import { useCallback, useEffect, useState } from "react";
import { DEFAULT_PM_HUB_URL, type PmHubSnapshot } from "../../shared/pm-hub-types.ts";
import { formatHubHostLabel, isFlybotsScopePeer } from "../../shared/pm-hub-scope.ts";

export function PmHubAccountCard({ onOpenContact }: { onOpenContact: (contactId: string) => void }) {
  const api = window.flybots.pmHub;
  const [snapshot, setSnapshot] = useState<PmHubSnapshot | null>(null);
  const [serverUrl, setServerUrl] = useState(DEFAULT_PM_HUB_URL);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    if (!api) return;
    const res = await api({ op: "status" });
    if (res.ok) {
      setSnapshot(res.value);
      if (res.value.serverUrl) setServerUrl(res.value.serverUrl);
    }
  }, [api]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const off = window.flybots.onPmHub?.(() => {
      void load();
    });
    return () => {
      off?.();
    };
  }, [load]);

  if (!api) return null;

  const submit = async (op: "login" | "register") => {
    if (busy || !username.trim() || password.length < 6) return;
    setBusy(true);
    setError("");
    try {
      const res = await api({ op, serverUrl: serverUrl.trim() || DEFAULT_PM_HUB_URL, username: username.trim(), password });
      if (res.ok) {
        setSnapshot(res.value);
        setPassword("");
      } else {
        setError(res.error.message);
      }
    } finally {
      setBusy(false);
    }
  };

  if (snapshot?.loggedIn) {
    const isSelf = (pmId: string) =>
      pmId === snapshot.selfPmId ||
      (snapshot.selfPmId !== "" && pmId.startsWith(`${snapshot.selfPmId}::`));
    const peers = snapshot.pms.filter((p) => !isSelf(p.pmId) && isFlybotsScopePeer(p));
    const onlineCount = peers.filter((p) => p.online).length;
    return (
      <section className="pm-hub-card" aria-label="Account PMs" style={{ padding: 14, borderRadius: 12, border: "1px solid var(--border, #e5e7eb)", marginBottom: 16 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <div>
            <strong>{snapshot.username} @ {snapshot.serverUrl}</strong>
            <div style={{ fontSize: 12, opacity: 0.75 }}>
              {snapshot.connected ? "Connected" : "Reconnecting…"} · {onlineCount} / {peers.length} online · 自动同步本机 Agent · P2P 端到端加密
            </div>
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" disabled={busy} onClick={() => {
              setBusy(true);
              void api({ op: "refresh" }).then((res) => { if (res.ok) setSnapshot(res.value); }).finally(() => setBusy(false));
            }}>Refresh</button>
            <button type="button" disabled={busy} onClick={() => {
              setBusy(true);
              void api({ op: "logout" }).then((res) => { if (res.ok) setSnapshot(res.value); }).finally(() => setBusy(false));
            }}>Sign out</button>
          </div>
        </div>
        {snapshot.error && <p role="alert" style={{ fontSize: 12, color: "#b45309", marginTop: 8 }}>{snapshot.error}</p>}
        {peers.length > 0 ? (
          <div style={{ display: "grid", gap: 6, marginTop: 10 }}>
            {peers.map((pm) => {
              const hostLabel = formatHubHostLabel(pm.hostname);
              return (
                <button
                  key={pm.pmId}
                  type="button"
                  onClick={() => onOpenContact(`hub:${pm.pmId}`)}
                  style={{ display: "flex", justifyContent: "space-between", alignItems: "center", padding: "8px 10px", borderRadius: 8, border: "1px solid var(--border, #e5e7eb)", textAlign: "left" }}
                >
                  <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                    <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: "50%", background: pm.online ? "#22c55e" : "#f59e0b" }} />
                    <span><strong>{pm.name}</strong>{hostLabel && <small style={{ opacity: 0.7 }}> (来自 {hostLabel})</small>}</span>
                  </span>
                  <small style={{ opacity: 0.8 }}>{pm.online ? "在线 · P2P" : "离线 · 可排队"}</small>
                </button>
              );
            })}
          </div>
        ) : (
          <p style={{ fontSize: 12, opacity: 0.75, marginTop: 8 }}>
            在其他电脑或手机的 Flybots 上登录同一账号，即可共享 Agent 列表并通过 P2P 端到端加密对话。
          </p>
        )}
      </section>
    );
  }

  return (
    <section className="pm-hub-card" aria-label="Account PMs" style={{ padding: 14, borderRadius: 12, border: "1px solid var(--border, #e5e7eb)", marginBottom: 16 }}>
      <h4 style={{ margin: "0 0 6px" }}>Account PM login</h4>
      <p style={{ fontSize: 12, opacity: 0.75, margin: "0 0 10px" }}>
        登录后自动同步本机 Agent · P2P 端到端加密
      </p>
      {error && <p role="alert" style={{ fontSize: 12, color: "#b91c1c", margin: "0 0 8px" }}>{error}</p>}
      <div style={{ display: "grid", gap: 8 }}>
        <input aria-label="Hub server" placeholder={DEFAULT_PM_HUB_URL} value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} />
        <input aria-label="Hub username" placeholder="Username" value={username} onChange={(e) => setUsername(e.target.value)} />
        <input aria-label="Hub password" type="password" placeholder="Password (6+ chars)" value={password} onChange={(e) => setPassword(e.target.value)} />
        <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
          <button type="button" disabled={busy || !username.trim() || password.length < 6} onClick={() => void submit("register")}>Register</button>
          <button type="button" disabled={busy || !username.trim() || password.length < 6} onClick={() => void submit("login")}>Sign in</button>
        </div>
      </div>
    </section>
  );
}
