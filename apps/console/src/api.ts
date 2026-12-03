/** Provider API wrapper. Staging: Cloudflare Access + allowlist supply identity; local dev pastes a test token. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}

export function createConsole(apiBase: string, token: string) {
  const base = apiBase.trim().replace(/\/+$/, "");
  async function call<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await fetch(`${base}${path}`, {
      ...init,
      headers: { "content-type": "application/json", authorization: `Bearer ${token}`, ...init?.headers },
    });
    const body = (await res.json().catch(() => ({}))) as T & { code?: string };
    if (!res.ok) throw new ApiError(res.status, (body as { code?: string }).code ?? `http-${res.status}`);
    return body as T;
  }
  return {
    approve: (requestId: string) =>
      call(`/p/requests/${requestId}/approve`, { method: "POST", body: JSON.stringify({}) }),
    reject: (requestId: string, reason: string) =>
      call(`/p/requests/${requestId}/reject`, { method: "POST", body: JSON.stringify({ reason }) }),
  changeSubscription: (botId: string, status: string, reason: string, confirm: boolean, endAt?: string) =>
    call<{ subscription: { status: string; plan: string; endAt: string } }>(`/p/subscriptions/${botId}`, {
      method: "PUT",
      body: JSON.stringify({ status, reason, confirm, endAt }),
    }),
  getSubscription: (botId: string) =>
    call<{ subscription: { status: string; plan: string; endAt: string } }>(`/p/subscriptions/${botId}`),
    kill: (botId: string, reason: string) =>
      call(`/p/bots/${botId}/kill`, { method: "POST", body: JSON.stringify({ reason, confirm: true }) }),
    restore: (botId: string, reason: string) =>
      call(`/p/bots/${botId}/restore`, { method: "POST", body: JSON.stringify({ reason }) }),
    killMany: (botIds: string[], reason: string) =>
      call<{ results: { botId: string; ok: boolean }[]; killed: number }>(`/p/bots/kill-many`, { method: "POST", body: JSON.stringify({ botIds, reason, confirm: true }) }),
    restoreMany: (botIds: string[], reason: string) =>
      call<{ results: { botId: string; ok: boolean }[]; restored: number }>(`/p/bots/restore-many`, { method: "POST", body: JSON.stringify({ botIds, reason }) }),
    llmStop: (reason: string) =>
      call("/p/llm/stop", { method: "POST", body: JSON.stringify({ reason }) }),
    llmResume: () => call("/p/llm/resume", { method: "POST", body: JSON.stringify({}) }),
    botStatus: (botId: string) => call<{ status: string }>(`/m/${botId}/status`),
  requests: (status?: string) =>
    call<{ requests: { id: string; tenantId: string; status: string; createdAt: string; requesterEmail: string | null }[] }>(
      `/p/requests${status ? `?status=${status}` : ""}`,
    ),
  bots: () =>
    call<{ bots: { botId: string; tenantId: string; publicWidgetId: string; status: string; contact: string | null; createdAt: string }[] }>(`/p/bots`),
  voice: (botId: string) =>
    call<{ settings: { allowed: boolean; input: boolean; language: string | null }; effective: boolean; usage: { transcribes: number } }>(`/p/bots/${botId}/voice`),
  setVoiceAllowed: (botId: string, allowed: boolean) =>
    call<{ settings: { allowed: boolean; input: boolean; language: string | null }; effective: boolean }>(`/p/bots/${botId}/voice`, {
      method: "POST",
      body: JSON.stringify({ allowed }),
    }),
  clients: () =>
    call<{ clients: { tenantId: string; email: string; orgName: string | null; createdAt: string; bots: { botId: string; publicWidgetId: string; status: string; createdAt: string }[]; status: string }[] }>(`/p/clients`),
  clientGrants: (tenantId: string) =>
    call<{ grants: { id: string; scope: string; expiresAt: string; revokedAt: string | null; active: boolean }[] }>(`/p/clients/${tenantId}/grants`),
  clientContent: (tenantId: string) =>
    call<{ tenantId: string; email: string | null; bots: { botId: string; publicWidgetId: string; status: string; contact: string | null }[]; origins: { botId: string; origins: string[] }[]; documents: { key: string; botId: string; source: string; status: string; version: number; excerpt: string }[]; faqs: { id: string; botId: string; q: string; a: string; status: string }[]; unanswered: { q: string; at: string; reason: string }[]; keys: { mode: string; fingerprint: string | null }[] }>(`/p/clients/${tenantId}/content`),
  setClientContact: (tenantId: string, botId: string, contact: string | null) =>
    call<{ botId: string; contact: string | null }>(`/p/clients/${tenantId}/contact`, {
      method: "POST",
      body: JSON.stringify({ botId, contact }),
    }),
  addClientOrigin: (tenantId: string, botId: string, origin: string) =>
    call<{ origins: string[] }>(`/p/clients/${tenantId}/origins`, {
      method: "POST",
      body: JSON.stringify({ botId, origin }),
    }),
  alerts: () =>
    call<{ alerts: { tenantId: string; botId: string; level: number; at: string }[] }>(`/p/usage/alerts`),
  keyStatus: (botId: string) =>
    call<{ mode: string; fingerprint: string | null; updatedAt: string | null }>(`/p/bots/${botId}/key`),
  setKey: (botId: string, mode: "managed" | "byok" | "platform", key?: string) =>
    call<{ mode: string; fingerprint: string | null; updatedAt: string | null }>(`/p/bots/${botId}/key`, {
      method: "POST",
      body: JSON.stringify(key === undefined ? { mode } : { mode, key }),
    }),
  clearKey: (botId: string) =>
    call<{ mode: string; fingerprint: string | null; updatedAt: string | null }>(`/p/bots/${botId}/key`, {
      method: "DELETE",
    }),
  getBranding: (botId: string) =>
    call<{ botId: string; brandingAllowed: boolean }>(`/p/bots/${botId}/branding`),
  setBranding: (botId: string, enabled: boolean) =>
    call<{ botId: string; brandingAllowed: boolean }>(`/p/bots/${botId}/branding`, {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),
  getBotConfig: (botId: string) =>
    call<{ botId: string; config: Record<string, string | boolean | null> }>(`/p/bots/${botId}/config`),
  setBotConfig: (botId: string, config: Record<string, unknown>) =>
    call<{ botId: string; config: Record<string, string | boolean | null> }>(`/p/bots/${botId}/config`, {
      method: "POST",
      body: JSON.stringify({ config }),
    }),
  getWatermark: () =>
    call<{ watermark: { text: string; link: string | null } }>(`/p/watermark`),
  setWatermark: (text: string, link: string | null) =>
    call<{ watermark: { text: string; link: string | null } }>(`/p/watermark`, {
      method: "POST",
      body: JSON.stringify({ text, link }),
    }),
  getBotWatermark: (botId: string) =>
    call<{ botId: string; watermarkEnabled: boolean }>(`/p/bots/${botId}/watermark`),
  setBotWatermark: (botId: string, enabled: boolean) =>
    call<{ botId: string; watermarkEnabled: boolean }>(`/p/bots/${botId}/watermark`, {
      method: "POST",
      body: JSON.stringify({ enabled }),
    }),
  getGlobalAppearance: () =>
    call<{ appearance: { displayName: string | null; welcomeMessage: string | null; brandColor: string | null; tone: string | null; instructions: string | null; placement: string | null; startersEnabled: boolean | null; visibility: boolean | null } }>(`/p/appearance`),
  setGlobalAppearance: (appearance: Record<string, unknown>) =>
    call<{ appearance: Record<string, unknown> }>(`/p/appearance`, {
      method: "POST",
      body: JSON.stringify(appearance),
    }),
  audit: (tenantId?: string) =>
    call<{ audit: { at: string; actor: string; action: string; entity: string; tenantId: string | null; reason?: string }[] }>(`/p/audit${tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : ""}`),
  analytics: (tenantId?: string, botId?: string) =>
    call<{ analytics: { totalChats: number; replays: number; moderated: number; handoffs: number; noAnswers: number; escalations: number; ingests: number; budgetExhausted: number; budgetAlerts: number; llmUnavailable: number; unansweredTotal: number } }>(`/p/analytics${tenantId || botId ? `?${tenantId ? `tenantId=${encodeURIComponent(tenantId)}` : ""}${tenantId && botId ? "&" : ""}${botId ? `botId=${encodeURIComponent(botId)}` : ""}` : ""}`),
  };
}

export type ConsoleApi = ReturnType<typeof createConsole>;
