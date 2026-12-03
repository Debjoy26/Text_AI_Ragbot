import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, createConsole } from "./api.js";
import "./responsive.css";

declare global {
  interface Window {
    google?: {
      accounts: {
        id: {
          initialize(opts: { client_id: string; callback: (r: { credential: string }) => void }): void;
          renderButton(el: HTMLElement, opts: Record<string, unknown>): void;
        };
      };
    };
  }
}

function Badge({ value, good = ["active"], bad = ["suspended", "revoked", "expired"] }: { value: string; good?: string[]; bad?: string[] }) {
  const color = good.includes(value) ? "#15803d" : bad.includes(value) ? "#b91c1c" : "#a16207";
  const bg = good.includes(value) ? "#dcfce7" : bad.includes(value) ? "#fee2e2" : "#fef9c3";
  return <span style={{ background: bg, color, borderRadius: 999, padding: "2px 10px", fontSize: 12, fontWeight: 600 }}>{value}</span>;
}

function Card({ children }: { children: React.ReactNode }) {
  return <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: 16, marginBottom: 12 }}>{children}</div>;
}

export default function App() {
  const [apiBase] = useState(() => {
    try {
      return localStorage.getItem("ragbot.consoleApiBase") ?? import.meta.env.VITE_API_BASE_URL ?? "https://text-ai-ragbot.onrender.com";
    } catch {
      return import.meta.env.VITE_API_BASE_URL ?? "https://text-ai-ragbot.onrender.com";
    }
  });
  const [token, setToken] = useState(() => { try { return localStorage.getItem("ragbot.consoleToken") ?? ""; } catch { return ""; } });
  const [googleClientId, setGoogleClientId] = useState(() => { try { return localStorage.getItem("ragbot.consoleGoogleClientId") ?? import.meta.env.VITE_GOOGLE_CLIENT_ID ?? ""; } catch { return import.meta.env.VITE_GOOGLE_CLIENT_ID ?? ""; } });
  const [tab, setTab] = useState<"requests" | "clients" | "bots" | "usage-alerts" | "kill-switches" | "watermark" | "branding">("requests");
  const [out, setOut] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [reason, setReason] = useState("recorded decision");

  const api = useMemo(
    () => (token ? createConsole(apiBase, token.replace(/^Bearer /, "")) : null),
    [apiBase, token],
  );

  function saveToken(t: string) {
    setToken(t);
    try { localStorage.setItem("ragbot.consoleToken", t); } catch { /* ignore */ }
  }

  const gsiDiv = useRef<HTMLDivElement | null>(null);
  const handleGoogleRef = useRef<(credential: string) => void>(() => {});
  handleGoogleRef.current = (credential: string) => {
    saveToken(credential);
    setOut({ kind: "ok", text: "Signed in with Google (staff only)." });
  };
  useEffect(() => {
    const render = () => {
      if (!window.google || !gsiDiv.current) return;
      gsiDiv.current.innerHTML = "";
      window.google.accounts.id.initialize({
        client_id: googleClientId,
        callback: (r: { credential: string }) => handleGoogleRef.current(r.credential),
      });
      window.google.accounts.id.renderButton(gsiDiv.current, { theme: "outline", size: "large" });
    };
    if (!googleClientId || !gsiDiv.current) return;
    if (window.google) {
      render();
      return;
    }
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    s.onload = render;
    document.head.appendChild(s);
  }, [googleClientId]);

  function signOut() {
    saveToken("");
    setOut({ kind: "ok", text: "Signed out (this browser only)." });
  }

  const NICE: Record<string, string> = {
    queue: "Service requests loaded.",
    clients: "Clients loaded.",
    bots: "Bots loaded.",
    alerts: "Usage alerts loaded.",
    "client-grants": "Client grants loaded.",
    "client-content": "Client content loaded.",
    audit: "Audit timeline loaded.",
    analytics: "Analytics loaded.",
    approve: "Request approved and bot provisioned.",
    reject: "Request rejected.",
    suspended: "Bot suspended.",
    revoked: "Bot revoked.",
    active: "Bot restored to active.",
    kill: "Kill switch engaged.",
    "kill-many": "Selected bots suspended.",
    "restore-many": "Selected bots restored.",
    status: "Public status checked.",
    subscription: "Subscription loaded.",
    "key-status": "Key status loaded.",
    "key-set-managed": "Managed key saved.",
    "key-set-byok": "BYOK key saved.",
    "key-revert": "Back to platform key.",
    "branding-status": "Branding status loaded.",
    "botcfg-save": "Bot appearance saved.",
    "branding-allow": "Advanced branding enabled for this bot.",
    "branding-disable": "Advanced branding disabled for this bot.",
    "watermark-status": "Watermark status loaded.",
    "wm-enable": "Watermark will show on this bot.",
    "wm-disable": "Watermark hidden for this bot.",
    "wm-get": "Watermark loaded.",
    "wm-save": "Watermark saved.",
    "appearance-get": "Appearance settings loaded.",
    "appearance-save": "Global appearance saved.",
    "llm-stop": "All LLM calls stopped platform-wide.",
    "llm-resume": "LLM calls resumed.",
    "delegated-contact": "Handoff contact set on behalf of client.",
    "delegated-origin": "Origin allowed on behalf of client.",
  };

  async function run(label: string, fn: () => Promise<unknown>, refresh?: () => void, opts?: { quiet?: boolean }): Promise<unknown> {
    // quiet: background auto-loads (mount effects) — never banner "ok", never spinner; errors still surface.
    if (!opts?.quiet) { setBusy(label); setOut(null); }
    try {
      const r = await fn();
      if (!opts?.quiet) setOut({ kind: "ok", text: NICE[label] ?? `${label}: ok` });
      refresh?.();
      return r;
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        saveToken("");
        setOut({ kind: "err", text: "Session expired — sign in again." });
        return undefined;
      }
      const msg = e instanceof ApiError ? `${e.code} (HTTP ${e.status})` : String(e);
      setOut({ kind: "err", text: `${label} FAILED: ${msg}` });
      return undefined;
    } finally {
      if (!opts?.quiet) setBusy(null);
    }
  }

  if (!api) {
    return (
      <div style={{ fontFamily: "system-ui", background: "#f8fafc", minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
        <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 16, padding: 32, maxWidth: 520, width: "100%" }}>
          <h1 style={{ marginTop: 0 }}>RAGbot Provider Console</h1>
          <p style={{ color: "#b91c1c", fontWeight: 600 }}>Staff only. Client portal accounts are rejected here by design.</p>
          <p style={{ color: "#475569" }}>Sign in with your staff Google account to review service requests and operate bots. Every change needs a reason and is audit-logged.</p>
          <div ref={gsiDiv} style={{ marginTop: 8 }} />
          {out && (
            <p style={{ background: out.kind === "ok" ? "#dcfce7" : "#fee2e2", padding: 10, borderRadius: 8 }}>{out.text}</p>
          )}
          {!googleClientId && (
            <details style={{ marginTop: 12 }}>
              <summary>Connection settings</summary>
              <p style={{ color: "#64748b", fontSize: 13 }}>No client ID was baked into this build. Paste the Google client ID for this deployment (same value as the portal).</p>
              <input
                value={googleClientId}
                onChange={(e) => { setGoogleClientId(e.target.value); try { localStorage.setItem("ragbot.consoleGoogleClientId", e.target.value); } catch { /* ignore */ } }}
                size={50}
                placeholder="xxx.apps.googleusercontent.com"
                style={{ width: "100%", boxSizing: "border-box" }}
              />
            </details>
          )}
          {import.meta.env.DEV && (
            <details style={{ marginTop: 8 }}>
              <summary>Or paste a token (local dev / testing)</summary>
              <label>Token{" "}
                <input value={token} onChange={(e) => saveToken(e.target.value)} size={48} placeholder="test-provider" style={{ width: "100%", boxSizing: "border-box" }} />
              </label>
            </details>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="rb-page">
      <header style={{ background: "#0f172a", color: "#fff", padding: "12px 20px", display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
        <strong>RAGbot Provider Console</strong>
        <span style={{ fontSize: 12, color: "#fbbf24" }}>Provider-only · separate identity required in staging/prod</span>
        {token ? (
          <span style={{ fontSize: 13 }}>Signed in <button onClick={signOut}>Sign out</button></span>
        ) : (
          <span style={{ fontSize: 13, color: "#fbbf24" }}>Not signed in</span>
        )}
      </header>
      <div className="rb-layout">
        <nav className="rb-nav">
          {(["requests", "clients", "bots", "usage-alerts", "kill-switches", "watermark", "branding"] as const).map((t) => (
            <button
              key={t}
              onClick={() => { setTab(t); setOut(null); }}
              disabled={!api}
              style={{
                padding: "8px 12px", borderRadius: 8, cursor: "pointer", textTransform: "capitalize",
                border: tab === t ? "1px solid #1d4ed8" : "1px solid transparent",
                background: tab === t ? "#dbeafe" : "transparent", fontWeight: tab === t ? 700 : 400,
              }}
            >
              {t === "requests" ? "Requests" : t === "clients" ? "Clients" : t === "bots" ? "Bots" : t === "usage-alerts" ? "Usage alerts" : t === "kill-switches" ? "Kill switches" : t === "watermark" ? "Watermark" : "Global appearance"}
            </button>
          ))}
        </nav>
        <main className="rb-main">
          {out && (
            <p style={{ background: out.kind === "ok" ? "#dcfce7" : "#fee2e2", padding: 10, borderRadius: 8 }}>
              {busy ? "Working… " : ""}{out.text}
            </p>
          )}
          {!api && (
            <Card>
              <p>Sign in with a staff Google account (must be on the provider allowlist). Client portal accounts are rejected here by design.</p>
              <label>Google client ID (same value as the portal){" "}
                <input
                  value={googleClientId}
                  onChange={(e) => { setGoogleClientId(e.target.value); try { localStorage.setItem("ragbot.consoleGoogleClientId", e.target.value); } catch { /* ignore */ } }}
                  size={50}
                  placeholder="xxx.apps.googleusercontent.com"
                />
              </label>
              <div ref={gsiDiv} style={{ marginTop: 8 }} />
              <details style={{ marginTop: 8 }}>
                <summary>Or paste a token (local dev / testing)</summary>
                <label>Token{" "}
                  <input value={token} onChange={(e) => saveToken(e.target.value)} size={48} placeholder="test-provider" />
                </label>
              </details>
            </Card>
          )}
          {tab === "requests" && <QueueTab api={api} reason={reason} setReason={setReason} run={run} />}
          {tab === "clients" && <ClientsTab api={api} run={run} />}
          {tab === "bots" && <BotsTab api={api} reason={reason} setReason={setReason} run={run} />}
          {tab === "usage-alerts" && <AlertsTab api={api} run={run} />}
          {tab === "kill-switches" && <KillTab api={api} reason={reason} setReason={setReason} run={run} />}
          {tab === "watermark" && <WatermarkTab api={api} run={run} />}
          {tab === "branding" && <BrandingTab api={api} run={run} />}
        </main>
      </div>
    </div>
  );
}

function ReasonBox({ reason, setReason }: { reason: string; setReason: (s: string) => void }) {
  return (
    <label style={{ fontSize: 13 }}>Reason (required, audit-logged){" "}
      <input value={reason} onChange={(e) => setReason(e.target.value)} size={40} placeholder="why is this changing?" />
    </label>
  );
}

function ClientsTab({ api, run }: {
  api: ReturnType<typeof createConsole> | null;
  run: (l: string, f: () => Promise<unknown>, r?: () => void, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [items, setItems] = useState<{ tenantId: string; email: string; orgName: string | null; createdAt: string; bots: { botId: string; publicWidgetId: string; status: string; createdAt: string }[]; status: string }[]>([]);
  const [q, setQ] = useState("");
  async function refresh() {
    if (!api) return;
    const r = (await run("clients", () => api!.clients(), undefined, { quiet: true })) as unknown as { clients: typeof items } | undefined;
    if (r) setItems(r.clients);
  }
  useEffect(() => { void refresh(); }, [api]);
  const needle = q.trim().toLowerCase();
  const matched = !needle ? items : items.filter((c) =>
    (c.orgName ?? "").toLowerCase().includes(needle) ||
    c.email.toLowerCase().includes(needle) ||
    c.tenantId.toLowerCase().includes(needle) ||
    c.bots.some((b) => b.publicWidgetId.toLowerCase().includes(needle) || b.botId.toLowerCase().includes(needle)),
  );
  // Newest first — latest signups on top.
  const shown = [...matched].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Clients {items.length > 0 && <span style={{ color: "#64748b", fontSize: 14 }}>({shown.length}/{items.length})</span>}</h2>
      <Card>
        <p style={{ color: "#64748b", fontSize: 13 }}>Every client tenant: contact, bots with status, overall state. Manage bots in the Bots tab.</p>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input value={q} onChange={(e) => setQ(e.target.value)} size={40} placeholder="Search name, email, tenant, widget id…" aria-label="Search clients" />
          <button disabled={!api} onClick={() => void refresh()}>Refresh</button>
        </div>
      </Card>
      {shown.map((c) => (
        <Card key={c.tenantId}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <strong>{c.orgName || c.email}</strong> <Badge value={c.status} good={["active"]} />
          </div>
          <p style={{ color: "#64748b", fontSize: 13 }}>{c.email} · <code style={{ fontSize: 12 }}>{c.tenantId.slice(0, 8)}…</code> · {c.bots.length} bot(s)</p>
          <ul style={{ margin: 0, paddingLeft: 20, fontSize: 13 }}>
            {c.bots.map((b) => <li key={b.botId}><code>{b.publicWidgetId}</code> — <Badge value={b.status} /> · <span style={{ color: "#64748b" }}>approved {new Date(b.createdAt).toLocaleString()}</span></li>)}
          </ul>
          <ClientDetail api={api} tenantId={c.tenantId} bots={c.bots} run={run} />
        </Card>
      ))}
      {shown.length === 0 && <Card><p style={{ color: "#64748b" }}>{items.length === 0 ? "No clients yet — approved requests create client tenants automatically." : `No clients match “${q.trim()}”.`}</p></Card>}
    </div>
  );
}

function ClientDetail({ api, tenantId, bots, run }: {
  api: ReturnType<typeof createConsole> | null; tenantId: string;
  bots: { botId: string; publicWidgetId: string; status: string }[];
  run: (l: string, f: () => Promise<unknown>, r?: () => void, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [open, setOpen] = useState(false);
  const [grants, setGrants] = useState<{ scope: string; expiresAt: string; active: boolean }[]>([]);
  const [content, setContent] = useState<null | Awaited<ReturnType<NonNullable<ReturnType<typeof createConsole>>["clientContent"]>>>(null);
  const [contact, setContact] = useState("");
  const [origin, setOrigin] = useState("");
  const [originBot, setOriginBot] = useState("");
  const [audit, setAudit] = useState<{ at: string; actor: string; action: string; entity: string; reason?: string }[]>([]);
  const [analytics, setAnalytics] = useState<{ totalChats: number; handoffs: number; noAnswers: number; escalations: number; ingests: number } | null>(null);
  async function refresh() {
    if (!api) return;
    const q = { quiet: true } as const;
    const g = (await run("client-grants", () => api!.clientGrants(tenantId), undefined, q)) as unknown as { grants: typeof grants } | undefined;
    if (g) setGrants(g.grants);
    const c = (await run("client-content", () => api!.clientContent(tenantId), undefined, q)) as unknown as typeof content | undefined;
    setContent(c ?? null);
    const a = (await run("audit", () => api!.audit(tenantId), undefined, q)) as unknown as { audit: typeof audit } | undefined;
    if (a) setAudit(a.audit.slice(0, 20));
    const an = (await run("analytics", () => api!.analytics(tenantId), undefined, q)) as unknown as { analytics: typeof analytics } | undefined;
    if (an) setAnalytics(an.analytics);
  }
  if (!open) {
    return <button disabled={!api} onClick={() => { setOpen(true); void refresh(); }}>Inspect (grant-gated)</button>;
  }
  const manage = grants.some((g) => g.active && g.scope === "manage");
  const canView = content !== null;
  return (
    <div style={{ marginTop: 8, borderTop: "1px solid #e2e8f0", paddingTop: 8 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
        <span style={{ fontSize: 13 }}>Grant: {grants.filter((g) => g.active).map((g) => `${g.scope}→${new Date(g.expiresAt).toLocaleDateString()}`).join(", ") || "none — ask the client to permit access from their portal"}</span>
        <button onClick={() => { setOpen(false); setContent(null); }}>Close</button>
        <button disabled={!api} onClick={() => void refresh()}>Reload</button>
      </div>
      {!canView && <p style={{ color: "#b45316", fontSize: 13 }}>No active grant — content is hidden until the client permits it.</p>}
      {canView && content && (
        <>
          <h4 style={{ margin: "8px 0 4px" }}>Knowledge</h4>
          {content.documents.length === 0 && <p style={{ color: "#64748b", fontSize: 13 }}>No documents.</p>}
          <ul style={{ fontSize: 13, margin: 0, paddingLeft: 20 }}>
            {content.documents.map((d, i) => <li key={i}><code>{d.key}</code> ({d.source}, {d.status})<br /><span style={{ color: "#64748b" }}>{d.excerpt.slice(0, 200)}{d.excerpt.length > 200 ? "…" : ""}</span></li>)}
          </ul>
          <h4 style={{ margin: "8px 0 4px" }}>FAQs</h4>
          {content.faqs.length === 0 && <p style={{ color: "#64748b", fontSize: 13 }}>No FAQs.</p>}
          <ul style={{ fontSize: 13, margin: 0, paddingLeft: 20 }}>
            {content.faqs.map((f) => <li key={f.id}>Q: {f.q}<br />A: {f.a} <Badge value={f.status} good={["approved"]} /></li>)}
          </ul>
          <h4 style={{ margin: "8px 0 4px" }}>Unanswered</h4>
          {content.unanswered.length === 0 ? <p style={{ color: "#64748b", fontSize: 13 }}>None.</p> : (
            <ul style={{ fontSize: 13, margin: 0, paddingLeft: 20 }}>
              {content.unanswered.map((u, i) => <li key={i}>“{u.q}” {u.reason === "escalation" && <strong style={{ color: "#b45316" }}>· escalated</strong>}</li>)}
            </ul>
          )}
          <h4 style={{ margin: "8px 0 4px" }}>Handoff contacts + keys</h4>
          <ul style={{ fontSize: 13, margin: 0, paddingLeft: 20 }}>
            {content.bots.map((b) => <li key={b.botId}><code>{b.publicWidgetId}</code> — contact: <strong>{b.contact ?? "not set"}</strong></li>)}
          </ul>
          <ul style={{ fontSize: 13, margin: 0, paddingLeft: 20 }}>
            {content.keys.map((k, i) => <li key={i}>key: {k.mode}{k.fingerprint ? ` (${k.fingerprint})` : ""}</li>)}
          </ul>
          <h4 style={{ margin: "8px 0 4px" }}>Timeline (visitor + client + provider, timestamped)</h4>
          {audit.length === 0 ? <p style={{ color: "#64748b", fontSize: 13 }}>No events yet.</p> : (
            <ul style={{ fontSize: 12, margin: 0, paddingLeft: 20 }}>
              {audit.map((e, i) => <li key={i}>{new Date(e.at).toLocaleString()} · {e.actor} · {e.action} · {e.entity}{e.reason ? ` · ${e.reason.slice(0, 80)}` : ""}</li>)}
            </ul>
          )}
          {analytics && <p style={{ fontSize: 13 }}>Chats: <strong>{analytics.totalChats}</strong> · Handoffs: <strong>{analytics.handoffs}</strong> · No answers: <strong>{analytics.noAnswers}</strong> · Escalations: <strong>{analytics.escalations}</strong> · Ingests: <strong>{analytics.ingests}</strong></p>}
          {manage && bots.length > 0 && (
            <div style={{ marginTop: 8 }}>
              <h4 style={{ margin: "8px 0 4px" }}>Act on their behalf (manage grant — audit-logged)</h4>
              <input value={contact} onChange={(e) => setContact(e.target.value)} size={40} placeholder="handoff contact" />{" "}
              <button disabled={!api || !contact} onClick={() => run("delegated-contact", () => api!.setClientContact(tenantId, bots[0].botId, contact)).then(() => { setContact(""); void refresh(); })}>Set handoff contact</button>
              <div style={{ marginTop: 4 }}>
                <input value={origin} onChange={(e) => setOrigin(e.target.value)} size={30} placeholder="example.com" />{" "}
                <select value={originBot} onChange={(e) => setOriginBot(e.target.value)}>
                  <option value="">bot…</option>
                  {bots.map((b) => <option key={b.botId} value={b.botId}>{b.publicWidgetId}</option>)}
                </select>{" "}
                <button disabled={!api || !origin || !originBot} onClick={() => run("delegated-origin", () => api!.addClientOrigin(tenantId, originBot, origin)).then(() => { setOrigin(""); void refresh(); })}>Allow origin</button>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function QueueTab({ api, reason, setReason, run }: {
  api: ReturnType<typeof createConsole> | null; reason: string; setReason: (s: string) => void;
  run: (l: string, f: () => Promise<unknown>, r?: () => void, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [filter, setFilter] = useState("pending");
  const [items, setItems] = useState<{ id: string; tenantId: string; status: string; createdAt: string; requesterEmail: string | null }[]>([]);
  async function refresh() {
    if (!api) return;
    const r = (await run("queue", () => api!.requests(filter === "all" ? undefined : filter), undefined, { quiet: true })) as unknown as
      { requests: { id: string; tenantId: string; status: string; createdAt: string; requesterEmail: string | null }[] } | undefined;
    if (r) setItems(r.requests);
  }
  useEffect(() => { void refresh(); }, [api, filter]);
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Service requests {items.length > 0 && <span style={{ color: "#64748b", fontSize: 14 }}>({items.length})</span>}</h2>
      <Card>
        <ReasonBox reason={reason} setReason={setReason} />{" "}
        <label style={{ fontSize: 13 }}>Show{" "}
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="pending">pending</option>
            <option value="approved">approved</option>
            <option value="rejected">rejected</option>
            <option value="all">all</option>
          </select>
        </label>{" "}
        <button disabled={!api} onClick={() => void refresh()}>Refresh</button>
      </Card>
      {items.length === 0 && <Card><p style={{ color: "#64748b" }}>Empty. Submit a request from the client portal to see it here.</p></Card>}
      {items.map((r) => (
        <Card key={r.id}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <Badge value={r.status} good={["approved"]} />
            <code style={{ fontSize: 12 }}>{r.id}</code>
            <span style={{ fontSize: 13 }}>{r.requesterEmail ?? "no email"} · {new Date(r.createdAt).toLocaleString()}</span>
          </div>
          {r.status === "pending" && (
            <div style={{ marginTop: 8, display: "flex", gap: 8 }}>
              <button disabled={!api} onClick={() => run(`approve ${r.id.slice(0, 8)}`, () => api!.approve(r.id), refresh)}>Approve + provision</button>
              <button disabled={!api || !reason} onClick={() => run(`reject ${r.id.slice(0, 8)}`, () => api!.reject(r.id, reason), refresh)}>Reject</button>
            </div>
          )}
        </Card>
      ))}
    </div>
  );
}

function BotsTab({ api, reason, setReason, run }: {
  api: ReturnType<typeof createConsole> | null; reason: string; setReason: (s: string) => void;
  run: (l: string, f: () => Promise<unknown>, r?: () => void, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [items, setItems] = useState<{ botId: string; tenantId: string; publicWidgetId: string; status: string; contact: string | null; createdAt: string }[]>([]);
  const [selected, setSelected] = useState("");
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [q, setQ] = useState("");
  const [sub, setSub] = useState<{ status: string; plan: string; endAt: string } | null>(null);
  const needle = q.trim().toLowerCase();
  const matched = !needle ? items : items.filter((b) =>
    b.publicWidgetId.toLowerCase().includes(needle) ||
    b.botId.toLowerCase().includes(needle) ||
    b.tenantId.toLowerCase().includes(needle) ||
    b.status.toLowerCase().includes(needle) ||
    (b.contact ?? "").toLowerCase().includes(needle),
  );
  // Newest first — latest provisioned bots on top.
  const shown = [...matched].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""));
  async function refresh() {
    if (!api) return;
    const r = (await run("bots", () => api!.bots(), undefined, { quiet: true })) as unknown as
      { bots: { botId: string; tenantId: string; publicWidgetId: string; status: string; contact: string | null; createdAt: string }[] } | undefined;
    if (r) {
      setItems(r.bots);
      if (!r.bots.some((b) => b.botId === selected) && r.bots.length > 0) {
        const newest = [...r.bots].sort((a, b) => (b.createdAt ?? "").localeCompare(a.createdAt ?? ""))[0];
        if (newest) setSelected(newest.botId);
      }
    }
  }
  useEffect(() => { void refresh(); }, [api]);
  const bot = items.find((b) => b.botId === selected);
  async function changeStatus(status: "suspended" | "revoked" | "active", needsConfirm: boolean) {
    if (!api || !bot) return;
    await run(status, () => api!.changeSubscription(bot.botId, status, reason, needsConfirm), refresh);
  }
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Bots {items.length > 0 && <span style={{ color: "#64748b", fontSize: 14 }}>({shown.length}/{items.length})</span>}</h2>
      <Card>
        <ReasonBox reason={reason} setReason={setReason} />{" "}
        <button disabled={!api} onClick={() => void refresh()}>Refresh</button>
      </Card>
      <Card>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <input value={q} onChange={(e) => setQ(e.target.value)} size={40} placeholder="Search widget id, bot, tenant, status, contact…" aria-label="Search bots" />
        </div>
      </Card>
      {shown.length > 0 && (
        <Card>
          <p style={{ color: "#64748b", fontSize: 13 }}>Bulk action on {checked.size} selected bot(s). Kill suspends serving immediately; restore revives. Reason is audit-logged.</p>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <button disabled={!api} onClick={() => setChecked(new Set(shown.map((b) => b.botId)))}>Select all</button>
            <button disabled={!api || checked.size === 0} onClick={() => setChecked(new Set())}>Clear</button>
            <button disabled={!api || !reason || checked.size === 0} onClick={() => run("kill-many", () => api!.killMany([...checked], reason)).then(() => { setChecked(new Set()); return refresh(); })} style={{ background: "#b91c1c", color: "#fff", border: 0, borderRadius: 8, padding: "8px 16px", cursor: "pointer" }}>Kill selected ({checked.size})</button>
            <button disabled={!api || !reason || checked.size === 0} onClick={() => run("restore-many", () => api!.restoreMany([...checked], reason)).then(() => { setChecked(new Set()); return refresh(); })}>Restore selected ({checked.size})</button>
          </div>
        </Card>
      )}
      {shown.map((b) => (
        <Card key={b.botId}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <input type="checkbox" aria-label={`Select ${b.publicWidgetId}`} checked={checked.has(b.botId)} onChange={(e) => setChecked((prev) => { const next = new Set(prev); if (e.target.checked) next.add(b.botId); else next.delete(b.botId); return next; })} />
            <strong>{b.publicWidgetId}</strong> <Badge value={b.status} />
            <button onClick={() => setSelected(b.botId)} disabled={selected === b.botId}>{selected === b.botId ? "Selected" : "Select"}</button>
            <code style={{ fontSize: 12 }}>{b.botId}</code>
            <span style={{ color: "#64748b", fontSize: 12 }}>Approved {new Date(b.createdAt).toLocaleString()}</span>
          </div>
          <p style={{ color: "#64748b", fontSize: 13 }}>Handoff contact (client-set, suggested to visitors on severity): <strong>{b.contact ?? "not set"}</strong></p>
          {selected === b.botId && (
            <div style={{ marginTop: 8, display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button disabled={!api || !reason} onClick={() => changeStatus("suspended", true)}>Suspend</button>
              <button disabled={!api || !reason} onClick={() => changeStatus("active", false)}>Restore / activate</button>
              <button disabled={!api || !reason} onClick={() => changeStatus("revoked", true)}>Revoke</button>
              <button disabled={!api || !reason} onClick={() => run("kill", () => api!.kill(b.botId, reason), refresh)}>Kill switch</button>
        <button disabled={!api} onClick={() => run("status", () => api!.botStatus(b.botId))}>Public status</button>
        <button disabled={!api} onClick={() => run("subscription", async () => {
          const s = await api!.getSubscription(b.botId);
          setSub({ status: s.subscription.status, plan: s.subscription.plan, endAt: s.subscription.endAt });
          return s.subscription;
        })}>Subscription</button>
            </div>
          )}
        </Card>
      ))}
      {sub && <Card><p>Plan <strong>{sub.plan}</strong> · <Badge value={sub.status} /> · Ends {new Date(sub.endAt).toLocaleString()}</p></Card>}
      {bot?.botId && <KeyPanel api={api} botId={bot.botId} run={run} />}
      {bot?.botId && <BrandingPanel api={api} botId={bot.botId} run={run} />}
      {bot?.botId && <VoicePanel api={api} botId={bot.botId} run={run} />}
      {shown.length === 0 && <Card><p style={{ color: "#64748b" }}>{items.length === 0 ? "No bots yet — approve a request first." : `No bots match “${q.trim()}”.`}</p></Card>}
    </div>
  );
}

function VoicePanel({ api, botId, run }: {
  api: ReturnType<typeof createConsole> | null; botId: string;
  run: (l: string, f: () => Promise<unknown>, r?: () => void, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [view, setView] = useState<{ settings: { allowed: boolean; input: boolean; language: string | null }; effective: boolean; usage: { transcribes: number } } | null>(null);
  async function refresh() {
    if (!api || !botId) return;
    const r = (await run("voice-status", () => api!.voice(botId), undefined, { quiet: true })) as unknown as typeof view | undefined;
    if (r) setView(r);
  }
  useEffect(() => { void refresh(); }, [api, botId]);
  if (!botId) return null;
  return (
    <Card>
      <h3 style={{ marginTop: 0 }}>Voice input — eligibility + kill switch</h3>
      <p style={{ color: "#64748b", fontSize: 13 }}>
        Voice serves this bot only while <strong>allowed here AND opted in by the client</strong> (portal Voice tab).
        Turning allowed off kills voice instantly; the text bot is unaffected.
      </p>
      {!view ? <p style={{ color: "#64748b" }}>Loading…</p> : (
        <>
          <p style={{ fontSize: 14 }}>Eligible: <strong>{view.settings.allowed ? "yes" : "no"}</strong> · Client opt-in: <strong>{view.settings.input ? "on" : "off"}{view.settings.language ? ` (${view.settings.language})` : ""}</strong> · Live: <strong>{view.effective ? "yes" : "no"}</strong> · Clips transcribed: <strong>{view.usage.transcribes}</strong></p>
          <button disabled={!api || view.settings.allowed} onClick={() => run("voice-allow", () => api!.setVoiceAllowed(botId, true)).then(() => refresh())}>Allow voice</button>{" "}
          <button disabled={!api || !view.settings.allowed} onClick={() => run("voice-block", () => api!.setVoiceAllowed(botId, false)).then(() => refresh())}>Kill voice</button>
        </>
      )}
    </Card>
  );
}

function KeyPanel({ api, botId, run }: {
  api: ReturnType<typeof createConsole> | null; botId: string;
  run: (l: string, f: () => Promise<unknown>, r?: () => void, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [status, setStatus] = useState<{ mode: string; fingerprint: string | null } | null>(null);
  const [mode, setMode] = useState<"managed" | "byok">("managed");
  const [key, setKey] = useState("");
  async function refresh() {
    if (!api || !botId) return;
    const r = (await run("key-status", () => api!.keyStatus(botId), undefined, { quiet: true })) as unknown as { mode: string; fingerprint: string | null } | undefined;
    if (r) { setStatus(r); setKey(""); }
  }
  useEffect(() => { void refresh(); }, [api, botId]);
  if (!botId) return null;
  return (
    <Card>
      <h3 style={{ marginTop: 0 }}>Gemini key — platform · provider-managed · client BYOK</h3>
      <p style={{ color: "#64748b", fontSize: 13 }}>
        Default is the shared platform key. Set <strong>managed</strong> when the client pays you for a dedicated key,
        or record a client-supplied key as <strong>byok</strong>. Only a fingerprint is ever shown back.
      </p>
      <p>Mode: <strong>{status?.mode ?? "platform"}</strong>
        {status?.fingerprint && <> · Key <code style={{ fontSize: 12 }}>{status.fingerprint}</code></>}</p>
      <label><input type="radio" checked={mode === "managed"} onChange={() => setMode("managed")} /> managed</label>{" "}
      <label><input type="radio" checked={mode === "byok"} onChange={() => setMode("byok")} /> byok</label>{" "}
      <input value={key} onChange={(e) => setKey(e.target.value)} size={45} placeholder="AIza… (paste, never displayed again)" />{" "}
      <button disabled={!api || !key} onClick={() => run(`key-set-${mode}`, () => api!.setKey(botId, mode, key)).then(() => refresh())}>Save key</button>{" "}
      <button disabled={!api || status?.mode === "platform"} onClick={() => run("key-revert", () => api!.clearKey(botId)).then(() => refresh())}>Back to platform</button>
    </Card>
  );
}

function BrandingPanel({ api, botId, run }: {
  api: ReturnType<typeof createConsole> | null; botId: string;
  run: (l: string, f: () => Promise<unknown>, r?: () => void, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [allowed, setAllowed] = useState<boolean | null>(null);
  const [wmEnabled, setWmEnabled] = useState<boolean | null>(null);
  const [draft, setDraft] = useState({ displayName: "", welcomeMessage: "", brandColor: "", tone: "", instructions: "", placement: "bottom-right", startersEnabled: true, visibility: true, challengeRequired: false });
  const [cfgLoaded, setCfgLoaded] = useState(false);
  async function refresh() {
    if (!api || !botId) return;
    const r = (await run("branding-status", () => api!.getBranding(botId), undefined, { quiet: true })) as unknown as { brandingAllowed: boolean } | undefined;
    if (r) setAllowed(r.brandingAllowed);
    const w = (await run("watermark-status", () => api!.getBotWatermark(botId), undefined, { quiet: true })) as unknown as { watermarkEnabled: boolean } | undefined;
    if (w) setWmEnabled(w.watermarkEnabled);
    const c = (await run("botcfg", () => api!.getBotConfig(botId), undefined, { quiet: true })) as unknown as { config: Record<string, string | boolean | null> } | undefined;
    if (c?.config) {
      const a = c.config;
      setDraft({
        displayName: (a.displayName as string) ?? "",
        welcomeMessage: (a.welcomeMessage as string) ?? "",
        brandColor: (a.brandColor as string) ?? "",
        tone: (a.tone as string) ?? "",
        instructions: (a.instructions as string) ?? "",
        placement: (a.placement as string) ?? "bottom-right",
        startersEnabled: (a.startersEnabled as boolean | null) ?? true,
        visibility: (a.visibility as boolean | null) ?? true,
        challengeRequired: (a.challengeRequired as boolean | null) ?? false,
      });
      setCfgLoaded(true);
    }
  }
  useEffect(() => { void refresh(); }, [api, botId]);
  if (!botId) return null;
  return (
    <>
      <Card>
        <h3 style={{ marginTop: 0 }}>Appearance for this bot — set by provider</h3>
        <p style={{ color: "#64748b", fontSize: 13 }}>Clients see this read-only in their portal. Leave a field empty to fall back to provider-global, then built-in defaults.</p>
        {!cfgLoaded ? <p style={{ color: "#64748b" }}>Loading…</p> : (
          <>
            <label>Display name<br /><input value={draft.displayName} onChange={(e) => setDraft({ ...draft, displayName: e.target.value })} size={40} placeholder="e.g. Acme Help" /></label><br /><br />
            <label>Welcome message<br /><input value={draft.welcomeMessage} onChange={(e) => setDraft({ ...draft, welcomeMessage: e.target.value })} size={60} placeholder="Hi! How can I help?" /></label><br /><br />
            <label>Brand color (hex)<br /><input value={draft.brandColor} onChange={(e) => setDraft({ ...draft, brandColor: e.target.value })} size={12} placeholder="#1d4ed8" /></label><br /><br />
            <label>Tone<br /><select value={draft.tone} onChange={(e) => setDraft({ ...draft, tone: e.target.value })}><option value="">default</option><option value="friendly">friendly</option><option value="professional">professional</option><option value="concise">concise</option></select></label><br /><br />
            <label>Placement<br /><select value={draft.placement} onChange={(e) => setDraft({ ...draft, placement: e.target.value })}><option value="bottom-right">bottom-right</option><option value="bottom-left">bottom-left</option></select></label><br /><br />
            <label>Instructions (private, guides answers)<br /><textarea value={draft.instructions} onChange={(e) => setDraft({ ...draft, instructions: e.target.value })} rows={3} cols={60} /></label><br /><br />
            <label><input type="checkbox" checked={draft.startersEnabled} onChange={(e) => setDraft({ ...draft, startersEnabled: e.target.checked })} /> Show conversation starters</label><br /><br />
            <label><input type="checkbox" checked={draft.visibility} onChange={(e) => setDraft({ ...draft, visibility: e.target.checked })} /> Widget visible</label><br /><br />
            <label><input type="checkbox" checked={draft.challengeRequired} onChange={(e) => setDraft({ ...draft, challengeRequired: e.target.checked })} /> Require Turnstile bot check for sessions</label><br />
            <p style={{ color: "#64748b", fontSize: 12 }}>Off by default (origin + rate limits apply). Turn on only for bots under abuse — the client site must then pass a Turnstile token, and TURNSTILE_SECRET must be set on the api service.</p>
            <button disabled={!api} onClick={() => run("botcfg-save", () => api!.setBotConfig(botId, {
              displayName: draft.displayName || null,
              welcomeMessage: draft.welcomeMessage || null,
              brandColor: draft.brandColor || null,
              tone: draft.tone || null,
              instructions: draft.instructions || null,
              placement: draft.placement,
              startersEnabled: draft.startersEnabled,
              visibility: draft.visibility,
              challengeRequired: draft.challengeRequired,
            })).then(() => refresh())}>Save appearance for this bot</button>
          </>
        )}
      </Card>
      <Card>
        <h3 style={{ marginTop: 0 }}>Advanced branding — provider-gated</h3>
        <p style={{ color: "#64748b", fontSize: 13 }}>Client sees Appearance tab only when enabled for this bot. Basic widget works without it; enable if client wants custom display name, welcome, brand color, tone.</p>
        <p>Allowed: <strong>{allowed === null ? "…" : allowed ? "yes — client can customize" : "no — basic only"}</strong></p>
        <div style={{ display: "flex", gap: 8 }}>
          <button disabled={!api || allowed === true} onClick={() => run("branding-allow", () => api!.setBranding(botId, true)).then(() => refresh())}>Enable for this bot</button>
          <button disabled={!api || allowed === false} onClick={() => run("branding-disable", () => api!.setBranding(botId, false)).then(() => refresh())}>Disable</button>
        </div>
      </Card>
      <Card>
        <h3 style={{ marginTop: 0 }}>Watermark — default on, provider can turn off per bot</h3>
        <p style={{ color: "#64748b", fontSize: 13 }}>Every bot shows watermark branding by default. Turn off for this bot on client request.</p>
        <p>Enabled: <strong>{wmEnabled === null ? "…" : wmEnabled ? "yes — watermark shown" : "no — hidden for this bot"}</strong></p>
        <div style={{ display: "flex", gap: 8 }}>
          <button disabled={!api || wmEnabled === true} onClick={() => run("wm-enable", () => api!.setBotWatermark(botId, true)).then(() => refresh())}>Show watermark</button>
          <button disabled={!api || wmEnabled === false} onClick={() => run("wm-disable", () => api!.setBotWatermark(botId, false)).then(() => refresh())}>Hide for this bot</button>
        </div>
      </Card>
    </>
  );
}

function AlertsTab({ api, run }: {
  api: ReturnType<typeof createConsole> | null;
  run: (l: string, f: () => Promise<unknown>, r?: () => void, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [alerts, setAlerts] = useState<{ tenantId: string; botId: string; level: number; at: string }[]>([]);
  async function refresh() {
    if (!api) return;
    const r = (await run("alerts", () => api!.alerts(), undefined, { quiet: true })) as unknown as
      { alerts: { tenantId: string; botId: string; level: number; at: string }[] } | undefined;
    if (r) setAlerts(r.alerts);
  }
  useEffect(() => { void refresh(); }, [api]);
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Usage alerts</h2>
      <Card>
        <p>Fires at 50 / 80 / 100% of a tenant's monthly budget. Empty is good news.</p>
        <button disabled={!api} onClick={() => void refresh()}>Refresh</button>
        {alerts.length > 0 ? (
          <ul>{alerts.map((a, i) => (
            <li key={i}><strong>{a.level}%</strong> — bot <code>{a.botId.slice(0, 8)}…</code> tenant <code>{a.tenantId.slice(0, 8)}…</code> at {new Date(a.at).toLocaleString()}</li>
          ))}</ul>
        ) : <p style={{ color: "#64748b" }}>No alerts recorded.</p>}
      </Card>
    </div>
  );
}

function KillTab({ api, reason, setReason, run }: {
  api: ReturnType<typeof createConsole> | null; reason: string; setReason: (s: string) => void;
  run: (l: string, f: () => Promise<unknown>, r?: () => void, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Global LLM kill switch</h2>
      <Card>
        <p><strong>Stops all LLM calls platform-wide, immediately.</strong> Budgets, per-bot switches, and WAF stay as they are. Use for cost spikes or incidents — then resume when clear. The switch is stored in the database, so it survives redeploys.</p>
        <ReasonBox reason={reason} setReason={setReason} />
        <div style={{ marginTop: 8, display: "flex", gap: 8 }}>
          <button disabled={!api || !reason} onClick={() => run("llm-stop", () => api!.llmStop(reason))} style={{ background: "#b91c1c", color: "#fff", border: 0, borderRadius: 8, padding: "8px 16px", cursor: "pointer" }}>
            Stop all LLM calls
          </button>
          <button disabled={!api} onClick={() => run("llm-resume", () => api!.llmResume())}>Resume</button>
        </div>
      </Card>
    </div>
  );
}

function WatermarkTab({ api, run }: {
  api: ReturnType<typeof createConsole> | null;
  run: (l: string, f: () => Promise<unknown>, r?: () => void, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [wmText, setWmText] = useState("");
  const [wmLink, setWmLink] = useState("");
  const [wmCurrent, setWmCurrent] = useState<{ text: string; link: string | null } | null>(null);
  async function refreshWm() {
    if (!api) return;
    const r = (await run("wm-get", () => api!.getWatermark(), undefined, { quiet: true })) as unknown as { watermark: { text: string; link: string | null } } | undefined;
    if (r) { setWmCurrent(r.watermark); setWmText(r.watermark.text); setWmLink(r.watermark.link ?? ""); }
  }
  useEffect(() => { void refreshWm(); }, [api]);
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Watermark — shown on every widget</h2>
      <Card>
        <p style={{ color: "#64748b", fontSize: 13 }}>Branding shown on every widget by default. Provider decides content here; turn off per bot in Bots → Branding on client request.</p>
        <p>Current: <strong>{wmCurrent ? `${wmCurrent.text}${wmCurrent.link ? ` (${wmCurrent.link})` : ""}` : "…"}</strong></p>
        <label>Text<br /><input value={wmText} onChange={(e) => setWmText(e.target.value)} size={40} placeholder="Powered by RAGbot" /></label><br /><br />
        <label>Link (optional)<br /><input value={wmLink} onChange={(e) => setWmLink(e.target.value)} size={50} placeholder="https://yourbrand.com" /></label><br /><br />
        <button disabled={!api || !wmText.trim()} onClick={() => run("wm-save", () => api!.setWatermark(wmText.trim(), wmLink.trim() || null)).then(() => refreshWm())}>Save watermark</button>
      </Card>
    </div>
  );
}

function BrandingTab({ api, run }: {
  api: ReturnType<typeof createConsole> | null;
  run: (l: string, f: () => Promise<unknown>, r?: () => void, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [draft, setDraft] = useState({ displayName: "", welcomeMessage: "", brandColor: "", tone: "", instructions: "", placement: "bottom-right", startersEnabled: true, visibility: true });
  const [loaded, setLoaded] = useState(false);
  async function load() {
    if (!api) return;
    const r = (await run("appearance-get", () => api!.getGlobalAppearance(), undefined, { quiet: true })) as unknown as { appearance: typeof draft } | undefined;
    if (r?.appearance) {
      const a = r.appearance as unknown as Record<string, string | boolean | null>;
      setDraft({
        displayName: (a.displayName as string) ?? "",
        welcomeMessage: (a.welcomeMessage as string) ?? "",
        brandColor: (a.brandColor as string) ?? "",
        tone: (a.tone as string) ?? "",
        instructions: (a.instructions as string) ?? "",
        placement: (a.placement as string) ?? "bottom-right",
        startersEnabled: a.startersEnabled ?? true,
        visibility: a.visibility ?? true,
      } as typeof draft);
      setLoaded(true);
    }
  }
  useEffect(() => { void load(); }, [api]);
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Global appearance — defaults for all bots</h2>
      <Card>
        <p style={{ color: "#64748b", fontSize: 13 }}>Provider-wide defaults applied to every bot widget. A client's per-bot Appearance (when you enable advanced branding for that bot) overrides these. Leave blank to keep built-in defaults.</p>
        {!loaded ? <p style={{ color: "#64748b" }}>Loading…</p> : (
          <>
            <label>Display name<br /><input value={draft.displayName} onChange={(e) => setDraft({ ...draft, displayName: e.target.value })} size={40} placeholder="e.g. Acme Help" /></label><br /><br />
            <label>Welcome message<br /><input value={draft.welcomeMessage} onChange={(e) => setDraft({ ...draft, welcomeMessage: e.target.value })} size={60} placeholder="Hi! How can I help?" /></label><br /><br />
            <label>Brand color (hex)<br /><input value={draft.brandColor} onChange={(e) => setDraft({ ...draft, brandColor: e.target.value })} size={12} placeholder="#1d4ed8" /></label><br /><br />
            <label>Tone<br /><select value={draft.tone} onChange={(e) => setDraft({ ...draft, tone: e.target.value })}><option value="">default</option><option value="friendly">friendly</option><option value="professional">professional</option><option value="concise">concise</option></select></label><br /><br />
            <label>Placement<br /><select value={draft.placement} onChange={(e) => setDraft({ ...draft, placement: e.target.value })}><option value="bottom-right">bottom-right</option><option value="bottom-left">bottom-left</option></select></label><br /><br />
            <label>Instructions (private, guides answers)<br /><textarea value={draft.instructions} onChange={(e) => setDraft({ ...draft, instructions: e.target.value })} rows={3} cols={60} /></label><br /><br />
            <label><input type="checkbox" checked={draft.startersEnabled} onChange={(e) => setDraft({ ...draft, startersEnabled: e.target.checked })} /> Show conversation starters</label><br /><br />
            <label><input type="checkbox" checked={draft.visibility} onChange={(e) => setDraft({ ...draft, visibility: e.target.checked })} /> Widget visible</label><br /><br />
            <button disabled={!api} onClick={() => run("appearance-save", () => api!.setGlobalAppearance({
              displayName: draft.displayName || null,
              welcomeMessage: draft.welcomeMessage || null,
              brandColor: draft.brandColor || null,
              tone: draft.tone || null,
              instructions: draft.instructions || null,
              placement: draft.placement,
              startersEnabled: draft.startersEnabled,
              visibility: draft.visibility,
            })).then(() => load())}>Save global appearance</button>{" "}
            <label style={{ color: "#64748b", fontSize: 12 }}>Clear a field (save empty) to fall back to built-in defaults.</label>
          </>
        )}
      </Card>
    </div>
  );
}
