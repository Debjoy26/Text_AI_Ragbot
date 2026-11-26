import { useMemo, useState } from "react";
import { createClient } from "./api.js";

const NULLS = {
  orgName: null,
  industry: null,
  websiteUrls: null,
  country: null,
  timezone: null,
  logoUrl: null,
  brandColor: null,
  billingName: null,
  billingEmail: null,
  billingPhone: null,
  billingAddress: null,
  taxNumber: null,
  contactCard: null,
};

export default function App() {
  const [apiBase, setApiBase] = useState("http://localhost:3000");
  const [token, setToken] = useState("");
  const [tab, setTab] = useState("request");
  const [out, setOut] = useState<string>("");
  const [email, setEmail] = useState("owner@example.com");
  const [requestId, setRequestId] = useState("");
  const [botId, setBotId] = useState("");
  const [docText, setDocText] = useState("Our refund policy allows returns within 30 days.");
  const [docKey, setDocKey] = useState("policy");
  const [faqQ, setFaqQ] = useState("What is the refund policy?");
  const [faqA, setFaqA] = useState("Returns within 30 days.");
  const [faqId, setFaqId] = useState("");
  const [origin, setOrigin] = useState("example.com");

  const api = useMemo(
    () => (token ? createClient(apiBase, token.replace(/^Bearer /, "")) : null),
    [apiBase, token],
  );

  async function run(label: string, fn: () => Promise<unknown>) {
    try {
      const r = await fn();
      setOut(`${label}: ${JSON.stringify(r)}`);
    } catch (e) {
      setOut(`${label} FAILED: ${e instanceof Error ? `${(e as { status?: number }).status ?? ""} ${e.message}` : e}`);
    }
  }

  return (
    <div style={{ fontFamily: "system-ui", maxWidth: 860, margin: "0 auto", padding: 16 }}>
      <h1>RAGbot Client Portal</h1>
      <p style={{ color: "#555" }}>
        Local dev: paste a <code>test-client:&lt;tenant-uuid&gt;:owner</code> token. Staging: Google sign-in
        supplies this automatically.
      </p>
      <label>
        API base <input value={apiBase} onChange={(e) => setApiBase(e.target.value)} size={32} />
      </label>{" "}
      <label>
        Token <input value={token} onChange={(e) => setToken(e.target.value)} size={48} placeholder="Bearer test-client:..." />
      </label>
      <nav style={{ margin: "12px 0", display: "flex", gap: 8 }}>
        {["request", "knowledge", "faqs", "origins", "subscription", "unanswered"].map((t) => (
          <button key={t} onClick={() => setTab(t)} disabled={!api} style={{ fontWeight: tab === t ? "bold" : undefined }}>
            {t}
          </button>
        ))}
      </nav>

      {tab === "request" && (
        <section>
          <h2>Service request</h2>
          <label>
            Email <input value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>{" "}
          <button
            disabled={!api}
            onClick={() =>
              run("request", async () => {
                const r = await api!.createRequest(
                  { ...NULLS, primaryEmail: email, termsVersion: "v1", termsAcceptedAt: new Date().toISOString() },
                  { intendedUse: null, expectedTraffic: null, plannedSources: null, requestedPlan: null },
                );
                setRequestId(r.requestId);
                return r;
              })
            }
          >
            Submit request
          </button>{" "}
          <button
            disabled={!api || !requestId}
            onClick={() => run("status", () => api!.getRequest(requestId))}
          >
            Check status
          </button>
          <p>Request ID: {requestId || "—"} (approval creates the bot; paste its botId below)</p>
          <label>
            Bot ID <input value={botId} onChange={(e) => setBotId(e.target.value)} size={40} />
          </label>
        </section>
      )}

      {tab === "knowledge" && (
        <section>
          <h2>Knowledge</h2>
          <label>
            Key <input value={docKey} onChange={(e) => setDocKey(e.target.value)} />
          </label>
          <br />
          <textarea value={docText} onChange={(e) => setDocText(e.target.value)} rows={4} cols={70} />
          <br />
          <button
            disabled={!api || !botId}
            onClick={() =>
              run("ingest", () =>
                api!.ingest(botId, docKey, { source: "text", content: docText, contentType: null }),
              )
            }
          >
            Ingest text
          </button>
        </section>
      )}

      {tab === "faqs" && (
        <section>
          <h2>FAQs → manifest</h2>
          <label>
            Q <input value={faqQ} onChange={(e) => setFaqQ(e.target.value)} size={50} />
          </label>
          <br />
          <label>
            A <input value={faqA} onChange={(e) => setFaqA(e.target.value)} size={50} />
          </label>
          <br />
          <button
            disabled={!api || !botId}
            onClick={() =>
              run("author", async () => {
                const r = await api!.authorFaq(botId, { q: faqQ, a: faqA, contact: null });
                setFaqId(r.faq.id);
                return r;
              })
            }
          >
            Author FAQ
          </button>{" "}
          <button disabled={!api || !faqId} onClick={() => run("approve", () => api!.approveFaq(faqId))}>
            Approve (public disclosure)
          </button>{" "}
          <button disabled={!api || !botId} onClick={() => run("publish", () => api!.publish(botId))}>
            Publish manifest
          </button>
          <p>FAQ ID: {faqId || "—"}</p>
        </section>
      )}

      {tab === "origins" && (
        <section>
          <h2>Allowed origins</h2>
          <label>
            Origin <input value={origin} onChange={(e) => setOrigin(e.target.value)} />
          </label>{" "}
          <button disabled={!api || !botId} onClick={() => run("add-origin", () => api!.addOrigin(botId, origin))}>
            Add (Owner only)
          </button>{" "}
          <button disabled={!api || !botId} onClick={() => run("origins", () => api!.origins(botId))}>
            List
          </button>
        </section>
      )}

      {tab === "subscription" && (
        <section>
          <h2>Subscription</h2>
          <button disabled={!api || !botId} onClick={() => run("subscription", () => api!.subscription(botId))}>
            View status
          </button>
        </section>
      )}

      {tab === "unanswered" && (
        <section>
          <h2>Unanswered questions</h2>
          <p style={{ color: "#555" }}>Candidates for FAQ approval. Never auto-published.</p>
          <button disabled={!api || !botId} onClick={() => run("unanswered", () => api!.unanswered(botId))}>
            Refresh
          </button>
        </section>
      )}

      <h3>Result</h3>
      <pre style={{ background: "#f3f4f6", padding: 12, whiteSpace: "pre-wrap" }}>{out || "—"}</pre>
    </div>
  );
}
