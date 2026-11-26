import { useMemo, useState } from "react";
import { createConsole } from "./api.js";

export default function App() {
  const [apiBase, setApiBase] = useState("http://localhost:3000");
  const [token, setToken] = useState("");
  const [out, setOut] = useState("");
  const [requestId, setRequestId] = useState("");
  const [botId, setBotId] = useState("");
  const [reason, setReason] = useState("recorded decision");

  const api = useMemo(() => createConsole(apiBase, token.replace(/^Bearer /, "")), [apiBase, token]);

  async function run(label: string, fn: () => Promise<unknown>) {
    try {
      setOut(`${label}: ${JSON.stringify(await fn())}`);
    } catch (e) {
      setOut(`${label} FAILED: ${e instanceof Error ? `${(e as { status?: number }).status ?? ""} ${e.message}` : e}`);
    }
  }

  return (
    <div style={{ fontFamily: "system-ui", maxWidth: 860, margin: "0 auto", padding: 16 }}>
      <h1>RAGbot Provider Console</h1>
      <p style={{ color: "#555" }}>
      Local dev: paste the <code>test-provider</code> token. Staging/prod: behind Cloudflare Access (Google/OTP,
      MFA, email allowlist) — never exposed publicly. No token is stored anywhere except this tab's memory.
      </p>
      <label>
        API base <input value={apiBase} onChange={(e) => setApiBase(e.target.value)} size={32} />
      </label>{" "}
      <label>
        Token <input value={token} onChange={(e) => setToken(e.target.value)} size={24} />
      </label>
      <div style={{ marginTop: 12, display: "grid", gap: 12 }}>
        <section style={{ border: "1px solid #ddd", padding: 12 }}>
          <h2>Service requests</h2>
          <label>
            Request ID <input value={requestId} onChange={(e) => setRequestId(e.target.value)} size={40} />
          </label>{" "}
          <button onClick={() => run("approve", () => api.approve(requestId))}>Approve + provision</button>{" "}
          <button onClick={() => run("reject", () => api.reject(requestId, reason))}>Reject</button>
        </section>
        <section style={{ border: "1px solid #ddd", padding: 12 }}>
          <h2>Subscription + bot</h2>
          <label>
            Bot ID <input value={botId} onChange={(e) => setBotId(e.target.value)} size={40} />
          </label>{" "}
          <label>
            Reason <input value={reason} onChange={(e) => setReason(e.target.value)} size={30} />
          </label>
          <div style={{ marginTop: 8, display: "flex", gap: 8, flexWrap: "wrap" }}>
            <button onClick={() => run("suspend", () => api.changeSubscription(botId, "suspended", reason, true))}>
              Suspend
            </button>
            <button onClick={() => run("revoke", () => api.changeSubscription(botId, "revoked", reason, true))}>
              Revoke
            </button>
            <button onClick={() => run("restore", () => api.restore(botId, reason))}>Restore</button>
            <button onClick={() => run("kill", () => api.kill(botId, reason))}>Kill switch</button>
            <button onClick={() => run("status", () => api.botStatus(botId))}>Public status</button>
          </div>
        </section>
        <section style={{ border: "1px solid #ddd", padding: 12 }}>
          <h2>Global LLM switch</h2>
          <button onClick={() => run("llm-stop", () => api.llmStop(reason))}>Stop all LLM calls</button>{" "}
          <button onClick={() => run("llm-resume", () => api.llmResume())}>Resume</button>
        </section>
      </div>
      <h3>Result</h3>
      <pre style={{ background: "#f3f4f6", padding: 12, whiteSpace: "pre-wrap" }}>{out || "—"}</pre>
    </div>
  );
}
