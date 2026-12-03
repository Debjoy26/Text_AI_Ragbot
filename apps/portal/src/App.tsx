import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError, createClient } from "./api.js";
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

type Tab = "dashboard" | "service" | "knowledge" | "faqs" | "origins" | "team" | "subscription" | "unanswered" | "install" | "appearance" | "voice";

const NULLS = {
  orgName: null, industry: null, websiteUrls: ["https://example.com"], country: null, timezone: null,
  logoUrl: null, brandColor: null, billingName: null, billingEmail: null, billingPhone: null,
  billingAddress: null, taxNumber: null, contactCard: null,
};

function load(key: string, fallback: string): string {
  try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; }
}
function save(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* private mode */ }
}

/** Read the verified email out of a Google ID token (client-side convenience only; the server re-verifies). */
function emailFromJwt(credential: string): string {
  try {
    const payload = JSON.parse(atob(credential.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return typeof payload.email === "string" && payload.email.includes("@") ? payload.email : "";
  } catch {
    return "";
  }
}

function Badge({ value, good = ["active"], bad = ["suspended", "revoked", "expired"] }: { value: string; good?: string[]; bad?: string[] }) {
  const color = good.includes(value) ? "#15803d" : bad.includes(value) ? "#b91c1c" : "#a16207";
  const bg = good.includes(value) ? "#dcfce7" : bad.includes(value) ? "#fee2e2" : "#fef9c3";
  return <span style={{ background: bg, color, borderRadius: 999, padding: "2px 10px", fontSize: 12, fontWeight: 600 }}>{value}</span>;
}

export default function App() {
  const [apiBase] = useState(() =>
    load("ragbot.apiBase", import.meta.env.VITE_API_BASE_URL ?? "https://text-ai-ragbot.onrender.com").trim().replace(/\/+$/, ""),
  );
  const [token, setToken] = useState(() => load("ragbot.token", ""));
  const [tenantId, setTenantId] = useState(() => load("ragbot.tenant", ""));
  const [role, setRole] = useState(() => load("ragbot.role", ""));
  const [googleClientId, setGoogleClientId] = useState(() => load("ragbot.googleClientId", import.meta.env.VITE_GOOGLE_CLIENT_ID ?? ""));
  const [tab, setTab] = useState<Tab>("dashboard");
  const [botId, setBotId] = useState("");
  const [email, setEmail] = useState(() => load("ragbot.email", ""));
  const [notice, setNotice] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const api = useMemo(() => (token ? createClient(apiBase, token.replace(/^Bearer /, "")) : null), [apiBase, token]);
  const gsiDiv = useRef<HTMLDivElement | null>(null);

  // Google Identity Services button (real sign-in when a client ID is configured).
  const handleGoogleRef = useRef<(credential: string) => void>(() => {});
  handleGoogleRef.current = (credential: string) => { void handleGoogle(credential); };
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

  function persistSession(t: string, tenant: string, roleName: string) {
    setToken(t); setTenantId(tenant); setRole(roleName);
    save("ragbot.token", t); save("ragbot.tenant", tenant); save("ragbot.role", roleName);
    save("ragbot.apiBase", apiBase);
  }

  async function handleGoogle(credential: string) {
    try {
      setBusy("google");
      const r = await createClient(apiBase, credential).authGoogle(credential);
      persistSession(credential, r.tenantId, r.role);
      const em = emailFromJwt(credential);
      if (em) {
        setEmail(em);
        save("ragbot.email", em);
      }
      setNotice({
        kind: "ok",
        text: (r as { requestId?: string }).requestId
          ? `Signed in. Service request pending (request ${(r as { requestId?: string }).requestId}).`
          : `Signed in as ${r.role}. Go to Service tab to submit your service request.`,
      });
    } catch (e) {
      setNotice({ kind: "err", text: `Google sign-in failed: ${e instanceof Error ? e.message : e}` });
    } finally {
      setBusy(null);
    }
  }

  function signOut() {
    setToken(""); setTenantId(""); setRole(""); setEmail("");
    try { localStorage.removeItem("ragbot.token"); localStorage.removeItem("ragbot.tenant"); localStorage.removeItem("ragbot.role"); localStorage.removeItem("ragbot.email"); } catch { /* ignore */ }
    setNotice({ kind: "ok", text: "Signed out (this browser only)." });
  }

  const NICE: Record<string, string> = {
    request: "Service request submitted — the provider will review it.",
    status: "Request status checked.",
    ingest: "Knowledge ingested and activated.",
    crawl: "Crawl finished — new pages ingested.",
    identity: "Website identity preview loaded.",
    author: "FAQ drafted (not public yet).",
    approve: "FAQ approved.",
    publish: "Manifest published — new version is live.",
    "add-origin": "Origin added.",
    origins: "Origin list refreshed.",
    invite: "Member invited.",
    grants: "Access grants loaded.",
    grant: "Provider access permitted.",
    "revoke-grant": "Provider access revoked.",
    subscription: "Subscription checked.",
    "key-save": "Gemini key saved.",
    "key-revert": "Back on the platform key.",
    unanswered: "Unanswered questions loaded.",
    "handoff-save": "Handoff contact saved.",
    "handoff-clear": "Handoff contact removed.",
    "delete-account": "Account deleted.",
    "load-config": "Appearance settings loaded.",
    "save-config": "Appearance saved.",
  };

  async function run(label: string, fn: () => Promise<unknown>, opts?: { quiet?: boolean }): Promise<unknown> {
    // quiet: background auto-loads (mount effects) — never banner "ok", never spinner; errors still surface.
    if (!opts?.quiet) { setBusy(label); setNotice(null); }
    try {
      const r = await fn();
      if (!opts?.quiet) setNotice({ kind: "ok", text: NICE[label] ?? `${label}: ok` });
      return r;
    } catch (e) {
      const msg = e instanceof ApiError ? `${e.code} (HTTP ${e.status})` : String(e);
      setNotice({ kind: "err", text: `${label} FAILED: ${msg}` });
      return undefined;
    } finally {
      if (!opts?.quiet) setBusy(null);
    }
  }

  if (!token) {
    return (
      <div style={{ fontFamily: "system-ui", background: "#f8fafc", minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 20 }}>
        <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 16, padding: 32, maxWidth: 520, width: "100%" }}>
          <h1 style={{ marginTop: 0 }}>RAGbot Client Portal</h1>
          <p style={{ color: "#475569" }}>Sign in to request a chatbot for your website, manage its knowledge, and install the widget. New here? Signing in creates your account and a service request for review.</p>
          <div ref={gsiDiv} style={{ marginTop: 8 }} />
          {notice && (
            <p style={{ background: notice.kind === "ok" ? "#dcfce7" : "#fee2e2", padding: 10, borderRadius: 8 }}>
              {busy ? "Working… " : ""}{notice.text}
            </p>
          )}
          {!googleClientId && (
            <details style={{ marginTop: 12 }}>
              <summary>Connection settings</summary>
              <p style={{ color: "#64748b", fontSize: 13 }}>No client ID was baked into this build. Paste the Google client ID for this deployment.</p>
              <input value={googleClientId} onChange={(e) => { setGoogleClientId(e.target.value); save("ragbot.googleClientId", e.target.value); }} size={50} placeholder="xxx.apps.googleusercontent.com" style={{ width: "100%", boxSizing: "border-box" }} />
            </details>
          )}
          {import.meta.env.DEV && (
            <details style={{ marginTop: 8 }}>
              <summary>Or paste a token (local dev / testing)</summary>
              <TestTokenBox onUse={(t) => { setToken(t); save("ragbot.token", t); setNotice({ kind: "ok", text: "Test token set. Open the Service tab to request, or Dashboard to load your bots." }); }} />
            </details>
          )}
        </div>
      </div>
    );
  }

  const tabs: { id: Tab; label: string }[] = [
    { id: "dashboard", label: "Overview" },
    { id: "service", label: "Service request" },
    { id: "knowledge", label: "Knowledge sources" },
    { id: "faqs", label: "FAQs" },
    { id: "origins", label: "Allowed origins" },
    { id: "team", label: "Team & access" },
    { id: "subscription", label: "Subscription & keys" },
    { id: "unanswered", label: "Unanswered questions" },
    { id: "install", label: "Install snippet" },
    { id: "appearance", label: "Appearance (provider-managed)" },
    { id: "voice", label: "Voice input" },
  ];

  return (
    <div className="rb-page">
      <header style={{ background: "#0f172a", color: "#fff", padding: "12px 20px", display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
        <strong>RAGbot Client Portal</strong>
        {tenantId ? (
          <span style={{ fontSize: 13 }}>Tenant <code>{tenantId.slice(0, 8)}…</code> · {role}{email ? ` · ${email}` : ""} <button onClick={signOut}>Sign out</button></span>
        ) : (
          <span style={{ fontSize: 13, color: "#fbbf24" }}>Not signed in</span>
        )}
      </header>
      <div className="rb-layout">
        <nav className="rb-nav">
          {tabs.map((t) => (
            <button
              key={t.id}
              onClick={() => { setTab(t.id); setNotice(null); }}
              disabled={t.id !== "service" && !api}
              style={{
                padding: "8px 12px", borderRadius: 8, cursor: "pointer",
                border: tab === t.id ? "1px solid #1d4ed8" : "1px solid transparent",
                background: tab === t.id ? "#dbeafe" : "transparent", fontWeight: tab === t.id ? 700 : 400,
              }}
            >
              {t.label}
            </button>
          ))}
        </nav>
        <main className="rb-main">
          {notice && (
            <p style={{ background: notice.kind === "ok" ? "#dcfce7" : "#fee2e2", padding: 10, borderRadius: 8 }}>
              {busy ? "Working… " : ""}{notice.text}
            </p>
          )}
          {tab === "dashboard" && <Dashboard api={api} tenantId={tenantId} botId={botId} setBotId={setBotId} setTab={setTab} />}
          <div style={{ display: tab === "service" ? undefined : "none" }}><ServiceTab api={api} tenantId={tenantId} botId={botId} setBotId={setBotId} run={run} /></div>
          <div style={{ display: tab === "knowledge" ? undefined : "none" }}><KnowledgeTab api={api} botId={botId} run={run} /></div>
          <div style={{ display: tab === "faqs" ? undefined : "none" }}><FaqsTab api={api} botId={botId} run={run} /></div>
          <div style={{ display: tab === "origins" ? undefined : "none" }}><OriginsTab api={api} botId={botId} run={run} /></div>
          <div style={{ display: tab === "team" ? undefined : "none" }}><TeamTab api={api} run={run} /></div>
          <div style={{ display: tab === "subscription" ? undefined : "none" }}><SubscriptionTab api={api} botId={botId} run={run} /></div>
          <div style={{ display: tab === "unanswered" ? undefined : "none" }}><UnansweredTab api={api} botId={botId} run={run} /></div>
          <div style={{ display: tab === "install" ? undefined : "none" }}><InstallTab api={api} apiBase={apiBase} botId={botId} /></div>
          <div style={{ display: tab === "appearance" ? undefined : "none" }}><AppearanceTab api={api} botId={botId} run={run} /></div>
          <div style={{ display: tab === "voice" ? undefined : "none" }}><VoiceTab api={api} botId={botId} run={run} /></div>
        </main>
      </div>
    </div>
  );
}

function useAsync<T>(fn: () => Promise<T>, deps: unknown[]): { data: T | null; refresh: () => void } {
  const [data, setData] = useState<T | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    fn().then((r) => { if (live) setData(r); }).catch(() => { if (live) setData(null); });
    return () => { live = false; };
  }, [tick, ...deps]);
  return { data, refresh: () => setTick((t) => t + 1) };
}

function Card({ children }: { children: React.ReactNode }) {
  return <div style={{ background: "#fff", border: "1px solid #e2e8f0", borderRadius: 12, padding: 16, marginBottom: 12 }}>{children}</div>;
}

function Dashboard({ api, tenantId, botId, setBotId, setTab }: {
  api: ReturnType<typeof createClient> | null; tenantId: string; botId: string;
  setBotId: (b: string) => void; setTab: (t: "service" | "knowledge" | "faqs" | "origins" | "subscription" | "unanswered" | "install") => void;
}) {
  const { data: bots } = useAsync(() => (api ? api.bots().then((r) => r.bots) : Promise.resolve([])), [api]);
  const selected = (bots ?? []).find((b) => b.botId === botId) ?? (bots ?? [])[0];
  useEffect(() => { if (selected && selected.botId !== botId) setBotId(selected.botId); }, [selected, botId, setBotId]);
  const { data: sub } = useAsync(
    () => (api && selected ? api.subscription(selected.botId).then((r) => r.subscription).catch(() => null) : Promise.resolve(null)),
    [api, selected?.botId],
  );
  const { data: unanswered } = useAsync(
    () => (api && selected ? api.unanswered(selected.botId).then((r) => r.unanswered).catch(() => []) : Promise.resolve([])),
    [api, selected?.botId],
  );
  const { data: analytics } = useAsync(
    () => (api && selected ? api.analytics(selected.botId).then((r) => r.analytics).catch(() => null) : Promise.resolve(null)),
    [api, selected?.botId],
  );
  if (!api) return <Card><p>Sign in to see your bots.</p></Card>;
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Overview</h2>
      {(bots ?? []).length === 0 && (
        <Card>
          <p>No bots yet. <button onClick={() => setTab("service")}>Request a service</button> — approval creates your first bot.</p>
        </Card>
      )}
      {(bots ?? []).map((b) => (
        <Card key={b.botId}>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <strong>{b.publicWidgetId}</strong> <Badge value={b.status} />
            <button onClick={() => setBotId(b.botId)} disabled={botId === b.botId}>{botId === b.botId ? "Selected" : "Select"}</button>
            <code style={{ fontSize: 12 }}>{b.botId}</code>
            <span style={{ color: "#64748b", fontSize: 12 }}>Approved {new Date(b.createdAt).toLocaleString()}</span>
          </div>
          <p style={{ color: "#64748b", fontSize: 13 }}>Handoff contact (suggested to visitors on severity): <strong>{b.contact ?? "not set"}</strong> — manage it in Subscription → Gemini key &amp; handoff.</p>
        </Card>
      ))}
      {selected && (
        <Card>
          <h3 style={{ marginTop: 0 }}>At a glance</h3>
          <p>Plan: <strong>{sub?.plan ?? "—"}</strong> · Status: {sub ? <Badge value={sub.status} /> : "—"} · Renews/ends: {sub?.endAt ? new Date(sub.endAt).toLocaleDateString() : "—"}</p>
          <p>Unanswered questions waiting for review: <strong>{unanswered?.length ?? 0}</strong></p>
          {analytics && <p style={{ fontSize: 13 }}>Chats: <strong>{analytics.totalChats}</strong> · Handoffs: <strong>{analytics.handoffs}</strong> · No answers: <strong>{analytics.noAnswers}</strong> · Escalations: <strong>{analytics.escalations}</strong> · Ingests: <strong>{analytics.ingests}</strong></p>}
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button onClick={() => setTab("knowledge")}>Add knowledge</button>
            <button onClick={() => setTab("faqs")}>Review FAQs</button>
            <button onClick={() => setTab("unanswered")}>Review unanswered</button>
            <button onClick={() => setTab("install")}>Install snippet</button>
          </div>
        </Card>
      )}
      {tenantId && <p style={{ color: "#64748b", fontSize: 12 }}>Tenant {tenantId}</p>}
    </div>
  );
}

function ServiceTab({ api, tenantId, botId, setBotId, run }: {
  api: ReturnType<typeof createClient> | null; tenantId: string; botId: string;
  setBotId: (b: string) => void; run: (l: string, f: () => Promise<unknown>, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [email, setEmail] = useState(() => load("ragbot.email", ""));
  const [requestId, setRequestId] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const emailOk = email.includes("@");
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Service request</h2>
      <Card>
        <p>Approval is manual: submit, and the provider provisions your bot (usually with an invoice outside this system). Your first sign-in already created a pending request — submit again only if you need another bot.</p>
        <label>Contact email (for approval + invoice — pre-filled from your Google sign-in) <input value={email} onChange={(e) => { setEmail(e.target.value); save("ragbot.email", e.target.value); }} size={40} placeholder="you@company.com" /></label>{" "}
        <button
          disabled={!api || !emailOk}
          onClick={() => run("request", async () => {
            const r = await api!.createRequest(
              { ...NULLS, primaryEmail: email, termsVersion: "v1", termsAcceptedAt: new Date().toISOString() },
              { intendedUse: null, expectedTraffic: null, plannedSources: null, requestedPlan: null },
            );
            setRequestId(r.requestId);
            return r;
          })}
        >Submit request</button>
      </Card>
      <Card>
        <label>Request ID <input value={requestId} onChange={(e) => setRequestId(e.target.value)} size={40} placeholder="paste after submit" /></label>{" "}
        <button
          disabled={!api || !requestId}
          onClick={() => run("status", async () => {
            const r = await api!.getRequest(requestId);
            setStatus(r.request.status);
            return r.request;
          })}
        >Check status</button>
        {status && <p>Status: <Badge value={status} good={["approved"]} /></p>}
        <p>Bot ID <input value={botId} onChange={(e) => setBotId(e.target.value)} size={40} placeholder="paste from approval" /></p>
      </Card>
      {tenantId && <p style={{ color: "#64748b", fontSize: 12 }}>Signed in as tenant {tenantId.slice(0, 8)}…</p>}
    </div>
  );
}

function KnowledgeTab({ api, botId, run }: {
  api: ReturnType<typeof createClient> | null; botId: string;
  run: (l: string, f: () => Promise<unknown>, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [key, setKey] = useState("welcome");
  const [text, setText] = useState("Our refund policy allows returns within 30 days.");
  const [url, setUrl] = useState("");
  const [sitemap, setSitemap] = useState("");
  const [crawlUrl, setCrawlUrl] = useState("");
  const [identity, setIdentity] = useState<{ name: string; purpose: string; sources: number } | null>(null);
  const [jobs, setJobs] = useState<{ id: string; status: string }[]>([]);
  async function ingest(source: "text" | "url" | "pdf", content: string) {
    const r = (await run("ingest", () =>
      api!.ingest(botId, key || "doc", { source, content, contentType: null }),
    )) as unknown as { job: { jobId: string; status: string } } | undefined;
    if (r) setJobs((j) => [{ id: r.job.jobId, status: r.job.status }, ...j].slice(0, 10));
  }
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Knowledge sources</h2>
      <Card>
        <p>Text, website URLs, or PDF bytes. Ingestion is validated, chunked, embedded and <em>atomically activated</em> — failures never replace live knowledge. Sitemap is optional.</p>
        <label>Key (stable name per item; re-ingesting the same key replaces it atomically) <input value={key} onChange={(e) => setKey(e.target.value)} /></label>
      </Card>
      <Card>
        <h3 style={{ marginTop: 0 }}>Direct text</h3>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} cols={70} />
        <br /><br />
        <button disabled={!api || !botId} onClick={() => ingest("text", text)}>Ingest text</button>
      </Card>
      <Card>
        <h3 style={{ marginTop: 0 }}>Website URL (SSRF-guarded fetch)</h3>
        <input value={url} onChange={(e) => setUrl(e.target.value)} size={60} placeholder="https://example.com/docs" />{" "}
        <button disabled={!api || !botId || !url} onClick={() => ingest("url", url)}>Ingest URL</button>
      </Card>
      <Card>
        <h3 style={{ marginTop: 0 }}>Sitemap (optional)</h3>
        <p style={{ color: "#64748b", fontSize: 13 }}>Paste your XML sitemap URL if you have one (e.g. <code>https://example.com/sitemap.xml</code>). We will fetch up to 5 URLs from it. Skip if you don't have a sitemap — single URLs above work fine.</p>
        <input value={sitemap} onChange={(e) => setSitemap(e.target.value)} size={60} placeholder="https://example.com/sitemap.xml" />{" "}
        <button disabled={!api || !botId || !sitemap} onClick={() => ingest("url", sitemap)}>Ingest sitemap</button>
      </Card>
      <Card>
        <h3 style={{ marginTop: 0 }}>Optional crawl (same site only)</h3>
        <p style={{ color: "#64748b", fontSize: 13 }}>Client opt-in: crawl up to 10 same-origin pages from a start URL. Depends on you — skip if single URLs/sitemap are enough.</p>
        <input value={crawlUrl} onChange={(e) => setCrawlUrl(e.target.value)} size={60} placeholder="https://example.com/" />{" "}
        <button disabled={!api || !botId || !crawlUrl} onClick={() => run("crawl", () => api!.crawl(botId, crawlUrl, 5))}>Crawl site</button>
        <div style={{ marginTop: 8 }}>
          <button disabled={!api || !botId} onClick={() => run("identity", async () => {
            const r = await api!.websiteIdentity(botId);
            setIdentity(r.identity);
            return r.identity.name;
          })}>Preview auto-inferred identity</button>
          {identity && <p style={{ fontSize: 13 }}>Name: <strong>{identity.name}</strong> · Sources: {identity.sources}<br />Purpose: {identity.purpose.slice(0, 200)}</p>}
          <p style={{ color: "#64748b", fontSize: 12 }}>Auto-infer = draft from your pages/profile for review — your provider applies it to the bot.</p>
        </div>
      </Card>
      <Card>
        <h3 style={{ marginTop: 0 }}>PDF attach (text or scanned)</h3>
        <p style={{ color: "#64748b", fontSize: 13 }}>Attach a PDF file. Text PDFs ingest directly; scanned/image PDFs are read with OCR when a Gemini key is configured, otherwise you get a clear message instead of garbage text. Max 20 MB.</p>
        <input
          type="file"
          accept="application/pdf,.pdf"
          disabled={!api || !botId}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (!f || !api) return;
            if (f.size > 20 * 1024 * 1024) { void run("ingest", async () => { throw new Error("PDF over 20 MB limit"); }); return; }
            const reader = new FileReader();
            reader.onload = () => {
              const dataUrl = String(reader.result ?? "");
              const b64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
              void ingest("pdf", b64);
            };
            reader.readAsDataURL(f);
            e.target.value = "";
          }}
        />
      </Card>
      <Card>
        <h3 style={{ marginTop: 0 }}>Recent jobs</h3>
        {jobs.length === 0 ? <p style={{ color: "#64748b" }}>No ingests this session yet.</p> : (
          <ul>{jobs.map((j) => <li key={j.id}><code>{j.id.slice(0, 8)}…</code> — <Badge value={j.status} good={["active"]} /></li>)}</ul>
        )}
      </Card>
    </div>
  );
}

function FaqsTab({ api, botId, run }: {
  api: ReturnType<typeof createClient> | null; botId: string;
  run: (l: string, f: () => Promise<unknown>, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [q, setQ] = useState("");
  const [a, setA] = useState("");
  const [contact, setContact] = useState("");
  const [faqId, setFaqId] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [version, setVersion] = useState<number | null>(null);
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>FAQs → public manifest</h2>
      <Card>
        <p>Only <em>approved</em> FAQs with recorded public-disclosure consent are published. Nothing auto-publishes.</p>
        <label>Question<br /><input value={q} onChange={(e) => setQ(e.target.value)} size={60} /></label><br /><br />
        <label>Answer<br /><textarea value={a} onChange={(e) => setA(e.target.value)} rows={3} cols={60} /></label><br /><br />
        <label>Contact (optional, shown with the answer)<br /><input value={contact} onChange={(e) => setContact(e.target.value)} size={60} /></label><br /><br />
        <button
          disabled={!api || !botId || !q || !a}
          onClick={() => run("author", async () => {
            const r = await api!.authorFaq(botId, { q, a, contact: contact || null });
            setFaqId(r.faq.id); setConfirmed(false);
            return r.faq;
          })}
        >1. Author FAQ (draft)</button>{" "}
        <label><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> I confirm this Q&amp;A is approved for public disclosure</label>{" "}
        <button
          disabled={!api || !faqId || !confirmed}
          onClick={() => run("approve", () => api!.approveFaq(faqId))}
        >2. Approve</button>
      </Card>
      <Card>
        <h3 style={{ marginTop: 0 }}>Publish manifest{version !== null && <> (live: v{version})</>}</h3>
        <p>Publishing snapshots all approved FAQs into a new immutable, signed manifest version.</p>
        <button
          disabled={!api || !botId}
          onClick={() => run("publish", async () => {
            const r = await api!.publish(botId);
            setVersion(r.manifest.version);
            return r.manifest;
          })}
        >3. Publish new version</button>
      </Card>
    </div>
  );
}

function OriginsTab({ api, botId, run }: {
  api: ReturnType<typeof createClient> | null; botId: string;
  run: (l: string, f: () => Promise<unknown>, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [origin, setOrigin] = useState("example.com");
  const [list, setList] = useState<string[] | null>(null);
  async function refresh(quiet = false) {
    if (!api || !botId) return;
    const r = (await run("origins", () => api!.origins(botId), quiet ? { quiet: true } : undefined)) as unknown as { origins: string[] } | undefined;
    if (r) setList(r.origins);
  }
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Allowed origins <span style={{ fontWeight: 400, fontSize: 13 }}>(Owner only — the widget answers nowhere else)</span></h2>
      <Card>
        <input value={origin} onChange={(e) => setOrigin(e.target.value)} size={40} placeholder="example.com" />{" "}
        <button disabled={!api || !botId} onClick={() => run("add-origin", () => api!.addOrigin(botId, origin)).then(() => refresh(true))}>Add</button>{" "}
        <button disabled={!api || !botId} onClick={() => refresh()}>Refresh list</button>
        {list && (list.length === 0 ? <p style={{ color: "#64748b" }}>No origins yet — the bot serves nothing until at least one is set.</p> : (
          <ul>{list.map((o) => <li key={o}><code>{o}</code></li>)}</ul>
        ))}
      </Card>
    </div>
  );
}

function TeamTab({ api, run }: {
  api: ReturnType<typeof createClient> | null;
  run: (l: string, f: () => Promise<unknown>, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [email, setEmail] = useState("");
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Team &amp; access</h2>
      <Card>
        <p>Invite a teammate by email. They join as <strong>Member</strong> on first Google sign-in (members can manage knowledge, but never members, origins, or grants — Owner only).</p>
        <input value={email} onChange={(e) => setEmail(e.target.value)} size={40} placeholder="colleague@company.com" />{" "}
        <button disabled={!api || !email.includes("@")} onClick={() => run("invite", () => api!.inviteMember(email))}>Invite member</button>
      </Card>
      <ProviderAccessCard api={api} run={run} />
    </div>
  );
}

function ProviderAccessCard({ api, run }: {
  api: ReturnType<typeof createClient> | null;
  run: (l: string, f: () => Promise<unknown>, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [grants, setGrants] = useState<{ id: string; scope: string; expiresAt: string; revokedAt: string | null; reason: string | null; active: boolean }[]>([]);
  const [scope, setScope] = useState<"view" | "manage">("view");
  const [days, setDays] = useState("7");
  const [reason, setReason] = useState("");
  async function refresh() {
    if (!api) return;
    const r = (await run("grants", () => api!.grants(), { quiet: true })) as unknown as { grants: typeof grants } | undefined;
    if (r) setGrants(r.grants);
  }
  useEffect(() => { void refresh(); }, [api]);
  if (!api) return null;
  return (
    <Card>
      <h3 style={{ marginTop: 0 }}>Provider access</h3>
      <p style={{ color: "#64748b", fontSize: 13 }}>
        Let the provider see your dashboard to help you. <strong>View</strong> = sees knowledge, FAQs, unanswered, contacts.{" "}
        <strong>Manage</strong> = also edits handoff contact + origins on your behalf. Nothing else is ever delegated —
        approvals, suspensions and billing stay provider-side regardless. Expires automatically; revoke anytime.
      </p>
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
        <label><input type="radio" checked={scope === "view"} onChange={() => setScope("view")} /> view</label>
        <label><input type="radio" checked={scope === "manage"} onChange={() => setScope("manage")} /> manage</label>
        <label>days <input value={days} onChange={(e) => setDays(e.target.value)} size={4} placeholder="7" /></label>
        <input value={reason} onChange={(e) => setReason(e.target.value)} size={36} placeholder="reason (audit-logged)" />
        <button disabled={!reason || !Number.isInteger(Number(days)) || Number(days) < 1} onClick={() => run("grant", () => api!.createGrant(scope, Number(days), reason)).then(() => { setReason(""); void refresh(); })}>Permit</button>
      </div>
      {grants.length > 0 && (
        <ul style={{ fontSize: 13, marginBottom: 0, paddingLeft: 20 }}>
          {grants.map((g) => (
            <li key={g.id}>
              <strong>{g.scope}</strong> → {new Date(g.expiresAt).toLocaleDateString()} · {g.active ? "active" : "ended"} · {g.reason}{" "}
              {g.active && <button onClick={() => run("revoke-grant", () => api!.revokeGrant(g.id)).then(() => void refresh())}>Revoke</button>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function SubscriptionTab({ api, botId, run }: {
  api: ReturnType<typeof createClient> | null; botId: string;
  run: (l: string, f: () => Promise<unknown>, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [sub, setSub] = useState<{ status: string; plan: string; endAt: string } | null>(null);
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Subscription &amp; keys</h2>
      <Card>
        <p>Billing is manual/offline — the provider records your plan after payment. There is no grace period: service stops at the end date (with 7-day and 1-day email reminders).</p>
        <button disabled={!api || !botId} onClick={() => run("subscription", async () => {
          const r = await api!.subscription(botId);
          setSub(r.subscription);
          return r.subscription;
        })}>Check status</button>
        {sub && (
          <p>Plan <strong>{sub.plan}</strong> · Status <Badge value={sub.status} /> · Ends {new Date(sub.endAt).toLocaleString()}</p>
        )}
      </Card>
      <KeySection api={api} run={run} />
      <HandoffCard api={api} botId={botId} run={run} />
      <Card>
        <h3 style={{ marginTop: 0, color: "#b91c1c" }}>Delete account</h3>
        <p style={{ color: "#64748b", fontSize: 13 }}>
          Revokes every bot immediately, removes knowledge, FAQs, origins and profile data,
          and signs this browser out. The same Gmail signing in again starts a fresh account.
          Audit records are retained per policy. This cannot be undone by you — contact the provider to restore from backup.
        </p>
        <DeleteAccountBox api={api} run={run} />
      </Card>
    </div>
  );
}

function HandoffCard({ api, botId, run }: {
  api: ReturnType<typeof createClient> | null; botId: string;
  run: (l: string, f: () => Promise<unknown>, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [contact, setContact] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  async function refresh() {
    if (!api || !botId) return;
    const r = (await run("bots", () => api!.bots(), { quiet: true })) as unknown as
      { bots: { botId: string; contact: string | null }[] } | undefined;
    const found = r?.bots.find((b) => b.botId === botId);
    if (found) { setContact(found.contact); setDraft(found.contact ?? ""); }
  }
  useEffect(() => { void refresh(); }, [api, botId]);
  if (!api || !botId) return null;
  return (
    <Card>
      <h3 style={{ marginTop: 0 }}>Handoff contact — who visitors get on severity</h3>
      <p style={{ color: "#64748b", fontSize: 13 }}>
        When the bot detects severity (explicit request, frustration, repeated no-answers) it suggests this contact
        instead of answering. Shown to visitors verbatim — put a name, email, or phone number, never secrets.
      </p>
      <p>Current: <strong>{contact ?? "not set"}</strong></p>
      <input value={draft} onChange={(e) => setDraft(e.target.value)} size={50} placeholder="help@example.com, +91-90000-00000" />{" "}
      <button disabled={!draft.trim()} onClick={() => run("handoff-save", () => api!.setContact(botId, draft.trim())).then(() => refresh())}>Save contact</button>{" "}
      <button disabled={!contact} onClick={() => run("handoff-clear", () => api!.setContact(botId, null)).then(() => refresh())}>Remove</button>
    </Card>
  );
}

function DeleteAccountBox({ api, run }: {
  api: ReturnType<typeof createClient> | null;
  run: (l: string, f: () => Promise<unknown>, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [reason, setReason] = useState("");
  const [armed, setArmed] = useState(false);
  if (!api) return null;
  if (!armed) {
    return <button onClick={() => setArmed(true)} style={{ background: "#fee2e2", border: "1px solid #b91c1c", borderRadius: 8, padding: "8px 16px", cursor: "pointer" }}>Delete my account…</button>;
  }
  return (
    <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
      <input value={reason} onChange={(e) => setReason(e.target.value)} size={40} placeholder="reason (required, audit-logged)" />
      <button
        disabled={!reason}
        onClick={() => run("delete-account", async () => {
          const r = await api!.deleteAccount(reason);
          try { localStorage.removeItem("ragbot.token"); localStorage.removeItem("ragbot.tenant"); localStorage.removeItem("ragbot.role"); } catch { /* ignore */ }
          window.location.reload();
          return r;
        })}
        style={{ background: "#b91c1c", color: "#fff", border: 0, borderRadius: 8, padding: "8px 16px", cursor: "pointer" }}
      >Confirm deletion</button>
      <button onClick={() => { setArmed(false); setReason(""); }}>Cancel</button>
    </div>
  );
}

function KeySection({ api, run }: {
  api: ReturnType<typeof createClient> | null;
  run: (l: string, f: () => Promise<unknown>, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [status, setStatus] = useState<{ mode: string; fingerprint: string | null } | null>(null);
  const [key, setKey] = useState("");
  async function refresh() {
    if (!api) return;
    const r = (await run("key-status", () => api!.keyStatus(), { quiet: true })) as unknown as { mode: string; fingerprint: string | null } | undefined;
    if (r) { setStatus(r); setKey(""); }
  }
  useEffect(() => { void refresh(); }, [api]);
  return (
    <Card>
      <h3 style={{ marginTop: 0 }}>Gemini key — who pays for AI calls</h3>
      <p style={{ color: "#64748b", fontSize: 13 }}>
        <strong>Platform</strong> (default): our shared key, counted against your plan limits.{" "}
        <strong>Bring your own key</strong>: your Google AI key, your Google bill — paste it below.
        We store only an encrypted copy plus a fingerprint; the key itself is never displayed back.
      </p>
      <p>Mode: <strong>{status?.mode ?? "platform"}</strong>
        {status?.fingerprint && <> · Key <code style={{ fontSize: 12 }}>{status.fingerprint}</code></>}</p>
      <input value={key} onChange={(e) => setKey(e.target.value)} size={50} placeholder="AIza… (your Gemini API key)" />{" "}
      <button disabled={!api || !key} onClick={() => run("key-save", () => api!.setKey("byok", key)).then(() => refresh())}>Use my key</button>{" "}
      <button disabled={!api || status?.mode === "platform"} onClick={() => run("key-revert", () => api!.clearKey()).then(() => refresh())}>Back to platform key</button>
    </Card>
  );
}

function UnansweredTab({ api, botId, run }: {
  api: ReturnType<typeof createClient> | null; botId: string;
  run: (l: string, f: () => Promise<unknown>, opts?: { quiet?: boolean }) => Promise<unknown>;
}) {
  const [items, setItems] = useState<{ q: string; at: string; reason: "no-answer" | "escalation" }[]>([]);
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Unanswered questions</h2>
      <Card>
        <p>Questions visitors asked that had no answer yet. <strong>Escalated</strong> ones hit severity (explicit request, frustration, repeated misses) — answer those first. Nothing here is published automatically.</p>
        <button disabled={!api || !botId} onClick={() => run("unanswered", async () => {
          const r = await api!.unanswered(botId);
          setItems(r.unanswered);
          return `${r.unanswered.length} item(s)`;
        })}>Refresh</button>
        {items.length > 0 && (
          <ul>{items.map((u, i) => <li key={i}>“{u.q}” <span style={{ color: "#64748b", fontSize: 12 }}>{new Date(u.at).toLocaleString()}</span>{u.reason === "escalation" && <strong style={{ color: "#b45309" }}> · escalated</strong>}</li>)}</ul>
        )}
      </Card>
    </div>
  );
}

function InstallTab({ api, apiBase, botId }: { api: ReturnType<typeof createClient> | null; apiBase: string; botId: string }) {
  // CDN base is provider infrastructure, baked in at build time — never a client input.
  const [cdn] = useState(() => import.meta.env.VITE_CDN_BASE_URL ?? "https://cdn.example.com");
  const [publicId, setPublicId] = useState("");
  const [auto, setAuto] = useState(true);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!api || !botId || !auto) return;
    let live = true;
    api.bots().then((r) => {
      if (!live) return;
      const found = r.bots.find((b) => b.botId === botId);
      if (found) setPublicId(found.publicWidgetId);
    }).catch(() => {});
    return () => { live = false; };
  }, [api, botId, auto]);
  const snippet = `<script src="${cdn}/v1/widget.js" data-bot="${publicId || "YOUR_PUBLIC_WIDGET_ID"}" data-api="${apiBase}" defer></script>`;
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Install on your website</h2>
      <Card>
        <h3 style={{ marginTop: 0 }}>Step 1 — copy the snippet</h3>
        <p>Pick your bot's public ID (Dashboard shows it as <code>w_…</code> after approval), then copy:</p>
        <label>Bot public ID <input value={publicId} onChange={(e) => { setAuto(false); setPublicId(e.target.value); }} size={30} placeholder="w_…" /></label>{botId ? <span style={{ color: "#64748b", fontSize: 13 }}> — filled from your selected Dashboard bot; edit to override</span> : null}<br /><br />
        <p style={{ color: "#64748b", fontSize: 13 }}>Widget code loads from our CDN — nothing to configure there.</p>
        <pre style={{ background: "#0f172a", color: "#e2e8f0", padding: 12, borderRadius: 8, overflowX: "auto" }}>{snippet}</pre>
        <button onClick={() => { void navigator.clipboard?.writeText(snippet).catch(() => {}); setCopied(true); setTimeout(() => setCopied(false), 2000); }}>
          {copied ? "Copied!" : "Copy snippet"}
        </button>
      </Card>
      <Card>
        <h3 style={{ marginTop: 0 }}>Step 2 — paste it into every page</h3>
        <p>Paste the snippet just before the closing <code>&lt;/body&gt;</code> tag of each page where the chat bubble should appear. No build step, no plugin to install — a plain <code>&lt;script&gt;</code> tag is the whole integration. It works on any site builder that allows custom HTML.</p>
      </Card>
      <Card>
        <h3 style={{ marginTop: 0 }}>Step 2b — real bot check (production only, optional for testing)</h3>
        <p style={{ color: "#64748b", fontSize: 13 }}>The snippet above uses a test handshake, which is fine for trying things out. Your provider enables the real bot check per bot (see Appearance → Bot check) — only then do you need the wiring below; the snippet is generated without a token because it is fresh per visitor and can't be baked in.</p>
        <pre style={{ background: "#0f172a", color: "#e2e8f0", padding: 12, borderRadius: 8, overflowX: "auto" }}>{`<script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>\n<div class="cf-turnstile" data-sitekey="YOUR_TURNSTILE_SITE_KEY" data-callback="onTurnstile" data-size="invisible"></div>\n<script>\n  function onTurnstile(token) {\n    var s = document.createElement("script");\n    s.src = "${cdn}/v1/widget.js";\n    s.dataset.bot = "${publicId || "YOUR_PUBLIC_WIDGET_ID"}";\n    s.dataset.api = "${apiBase}";\n    s.dataset.challenge = token;\n    document.body.appendChild(s);\n  }\n</script>`}</pre>
        <p style={{ color: "#64748b", fontSize: 13 }}>Skip this card entirely until launch — without it, the widget still works in staging mode.</p>
      </Card>
      <Card>
        <h3 style={{ marginTop: 0 }}>Step 3 — verify it answers</h3>
        <ol style={{ margin: 0, paddingLeft: 20 }}>
          <li>Open your page — the chat bubble appears bottom-right.</li>
          <li>Ask a question from your approved knowledge — the answer arrives with sources.</li>
          <li>Ask something unapproved — you get the polite no-answer message (nothing is ever invented).</li>
          <li>No bubble? Check: snippet before <code>&lt;/body&gt;</code>, your domain listed in the Origins tab, subscription active.</li>
        </ol>
      </Card>
      <Card>
        <h3 style={{ marginTop: 0 }}>Step 4 — removing it</h3>
        <p>Delete the snippet from your pages. The bot disappears immediately — no uninstall, no residue. Your knowledge and settings stay saved here for later.</p>
        <p style={{ color: "#64748b", fontSize: 13 }}>The snippet never contains secrets (the public ID is not authentication), and the bot serves only your allowlisted origins.</p>
      </Card>
    </div>
  );
}

function AppearanceTab({ api, botId, run }: { api: ReturnType<typeof createClient> | null; botId: string; run: (l: string, f: () => Promise<unknown>, opts?: { quiet?: boolean }) => Promise<unknown>; }) {
  const [cfg, setCfg] = useState<{ displayName: string | null; welcomeMessage: string | null; brandColor: string | null; tone: string | null; instructions: string | null; placement: string | null; startersEnabled: boolean | null; visibility: boolean | null; challengeRequired: boolean | null } | null>(null);
  const [wm, setWm] = useState<{ text: string; link: string | null } | null | undefined>(undefined);
  const [loaded, setLoaded] = useState(false);
  async function load() {
    if (!api || !botId) return;
    const r = (await run("load-config", () => api.websiteConfig(botId), { quiet: true })) as unknown as { config: typeof cfg } | undefined;
    if (r?.config) {
      setCfg(r.config);
      setLoaded(true);
    }
    try {
      const w = await api.watermark(botId);
      setWm(w.watermark);
    } catch { setWm(null); }
  }
  useEffect(() => { void load(); }, [api, botId]);
  if (!api || !botId) return <Card><p>Select a bot in Dashboard first.</p></Card>;
  const row = (label: string, value: string) => (
    <p style={{ margin: "4px 0", fontSize: 14 }}><span style={{ color: "#64748b" }}>{label}: </span><strong>{value}</strong></p>
  );
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Appearance (provider-managed)</h2>
      <Card>
        <p style={{ color: "#64748b", fontSize: 13 }}>Branding and watermark for this bot are set by your provider — shown here exactly as visitors see it. Contact your provider to change anything.</p>
        {!loaded ? <p style={{ color: "#64748b" }}>Loading…</p> : cfg && (
          <>
            {row("Assistant name", cfg.displayName ?? "default")}
            {row("Welcome message", cfg.welcomeMessage ?? "default")}
            {row("Brand color", cfg.brandColor ?? "default")}
            {row("Tone", cfg.tone ?? "default")}
            {row("Placement", cfg.placement ?? "bottom-right")}
            {row("Conversation starters", cfg.startersEnabled === false ? "hidden" : "shown")}
            {row("Widget visibility", cfg.visibility === false ? "hidden everywhere" : "visible")}
        {row("Bot check (Turnstile)", cfg.challengeRequired === true ? "required — visitors solve a challenge" : "off — origin + rate limits apply")}
            {row("Watermark", wm === undefined ? "…" : wm ? (wm.link ? `${wm.text} (${wm.link})` : wm.text) : "hidden for this bot")}
          </>
        )}
      </Card>
    </div>
  );
}

const VOICE_LANGS = ["auto", "en", "en-IN", "hi", "bn", "ta", "te", "mr", "gu", "kn", "ml", "pa"] as const;

function VoiceTab({ api, botId, run }: { api: ReturnType<typeof createClient> | null; botId: string; run: (l: string, f: () => Promise<unknown>, opts?: { quiet?: boolean }) => Promise<unknown>; }) {
  const [view, setView] = useState<{ settings: { allowed: boolean; input: boolean; language: string | null }; effective: boolean; usage: { transcribes: number } } | null>(null);
  const [input, setInput] = useState(false);
  const [lang, setLang] = useState<string>("auto");
  async function load() {
    if (!api || !botId) return;
    const r = (await run("voice-status", () => api!.voice(botId), { quiet: true })) as unknown as typeof view | undefined;
    if (r) {
      setView(r);
      setInput(r.settings.input);
      setLang(r.settings.language ?? "auto");
    }
  }
  useEffect(() => { void load(); }, [api, botId]);
  if (!api || !botId) return <Card><p>Select a bot in Dashboard first.</p></Card>;
  return (
    <div>
      <h2 style={{ marginTop: 0 }}>Voice input</h2>
      <Card>
        <p style={{ color: "#64748b", fontSize: 13 }}>Visitors speak, then review the transcript before Send. Only owners can change these settings.</p>
        {!view ? <p style={{ color: "#64748b" }}>Loading…</p> : (
          <>
            <p style={{ margin: "4px 0", fontSize: 14 }}><span style={{ color: "#64748b" }}>Provider eligibility: </span><strong>{view.settings.allowed ? "allowed" : "not allowed — ask your provider"}</strong></p>
            <p style={{ margin: "4px 0", fontSize: 14 }}><span style={{ color: "#64748b" }}>Status: </span><strong>{view.effective ? "live — visitors can speak" : "off"}</strong></p>
            <p style={{ margin: "4px 0", fontSize: 14 }}><span style={{ color: "#64748b" }}>Clips transcribed: </span><strong>{view.usage.transcribes}</strong></p>
            <label><input type="checkbox" checked={input} disabled={!view.settings.allowed} onChange={(e) => setInput(e.target.checked)} /> Let visitors speak (editable transcript before Send)</label>{" "}
            <label>Language hint{" "}
              <select value={lang} onChange={(e) => setLang(e.target.value)}>
                {VOICE_LANGS.map((l) => <option key={l} value={l}>{l === "auto" ? "Auto-detect" : l}</option>)}
              </select>
            </label>{" "}
            <button disabled={!view.settings.allowed} onClick={() => run("voice-save", () => api!.setVoice(botId, input, lang === "auto" ? null : lang)).then(() => load())}>Save</button>
            {!view.settings.allowed && <p style={{ color: "#64748b", fontSize: 13 }}>The toggle stays off until your provider enables voice for this bot.</p>}
          </>
        )}
      </Card>
    </div>
  );
}

function TestTokenBox({ onUse }: { onUse: (t: string) => void }) {
  const [v, setV] = useState("");
  return (
    <div>
      <input value={v} onChange={(e) => setV(e.target.value)} size={50} placeholder="Bearer test-client:..." />
      <button onClick={() => onUse(v.replace(/^Bearer /, ""))} disabled={!v}>Use token</button>
    </div>
  );
}
