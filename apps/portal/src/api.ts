/** Minimal client API wrapper. Staging: Google OAuth supplies the Bearer token; local dev pastes a test token. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}

export function createClient(apiBase: string, token: string) {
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
    createRequest: (profile: Record<string, unknown>, req: Record<string, unknown>) =>
      call<{ tenantId: string; requestId: string }>("/c/requests", {
        method: "POST",
        body: JSON.stringify({ profile, ...req }),
      }),
    getRequest: (id: string) => call<{ request: { status: string } }>(`/c/requests/${id}`),
    ingest: (botId: string, key: string, ingest: Record<string, unknown>) =>
      call<{ job: { jobId: string; status: string } }>("/c/ingest", {
        method: "POST",
        body: JSON.stringify({ botId, key, ingest }),
      }),
    job: (jobId: string) => call<{ job: { status: string } }>(`/c/ingest/${jobId}`),
    authorFaq: (botId: string, faq: Record<string, unknown>) =>
      call<{ faq: { id: string } }>("/c/faqs", {
        method: "POST",
        body: JSON.stringify({ botId, faq }),
      }),
    approveFaq: (faqId: string) =>
      call<{ faq: { status: string } }>(`/c/faqs/${faqId}/approve`, {
        method: "POST",
        body: JSON.stringify({ disclosureConfirmed: true }),
      }),
    publish: (botId: string) =>
      call<{ manifest: { version: number } }>("/c/manifests/publish", {
        method: "POST",
        body: JSON.stringify({ botId }),
      }),
    origins: (botId: string) => call<{ origins: string[] }>(`/c/bots/${botId}/origins`),
    addOrigin: (botId: string, origin: string) =>
      call<{ origins: string[] }>(`/c/bots/${botId}/origins`, {
        method: "POST",
        body: JSON.stringify({ origin }),
      }),
  subscription: (botId: string) =>
    call<{ subscription: { status: string; plan: string; endAt: string } }>(
      `/c/subscriptions?botId=${botId}`,
    ),
  deleteAccount: (reason: string) =>
    call<{ deleted: boolean; botsRevoked: string[]; docsRemoved: number; faqsRemoved: number }>(`/c/account`, {
      method: "DELETE",
      body: JSON.stringify({ confirm: true, reason }),
    }),
  grants: () =>
    call<{ grants: { id: string; scope: string; expiresAt: string; revokedAt: string | null; reason: string | null; active: boolean }[] }>(`/c/grants`),
  createGrant: (scope: "view" | "manage", daysValid: number, reason: string) =>
    call<{ grant: { id: string } }>(`/c/grants`, {
      method: "POST",
      body: JSON.stringify({ scope, daysValid, reason }),
    }),
  revokeGrant: (id: string) =>
    call<{ grant: { active: boolean } }>(`/c/grants/${id}`, { method: "DELETE" }),
  unanswered: (botId: string) =>
    call<{ unanswered: { q: string; at: string; reason: "no-answer" | "escalation" }[] }>(`/c/unanswered?botId=${botId}`),
  setContact: (botId: string, contact: string | null) =>
    call<{ botId: string; contact: string | null }>(`/c/bots/${botId}/contact`, {
      method: "POST",
      body: JSON.stringify({ contact }),
    }),
  keyStatus: () =>
    call<{ mode: string; fingerprint: string | null; updatedAt: string | null }>(`/c/key`),
  setKey: (mode: "byok" | "platform", key?: string) =>
    call<{ mode: string; fingerprint: string | null; updatedAt: string | null }>(`/c/key`, {
      method: "POST",
      body: JSON.stringify(key === undefined ? { mode } : { mode, key }),
    }),
  clearKey: () =>
    call<{ mode: string; fingerprint: string | null; updatedAt: string | null }>(`/c/key`, {
      method: "DELETE",
    }),
  bots: () =>
    call<{ bots: { botId: string; publicWidgetId: string; status: string; contact: string | null; createdAt: string }[] }>(`/c/bots`),
    voice: (botId: string) =>
      call<{ settings: { allowed: boolean; input: boolean; language: string | null }; effective: boolean; usage: { transcribes: number } }>(`/c/bots/${encodeURIComponent(botId)}/voice`),
    setVoice: (botId: string, input: boolean, language: string | null) =>
      call<{ settings: { allowed: boolean; input: boolean; language: string | null }; effective: boolean }>(`/c/bots/${encodeURIComponent(botId)}/voice`, {
        method: "POST",
        body: JSON.stringify({ input, language }),
      }),
    websiteConfig: (botId: string) =>
    call<{ config: { displayName: string | null; welcomeMessage: string | null; brandColor: string | null; tone: string | null; instructions: string | null; placement: string | null; startersEnabled: boolean | null; visibility: boolean | null; challengeRequired: boolean | null }; brandingAllowed: boolean }>(`/c/config?botId=${encodeURIComponent(botId)}`),
  watermark: (botId: string) =>
    call<{ watermark: { text: string; link: string | null } | null }>(`/m/${encodeURIComponent(botId)}/watermark`),
  crawl: (botId: string, startUrl: string, maxPages?: number) =>
    call<{ pages: number; jobs: string[] }>(`/c/crawl`, {
      method: "POST",
      body: JSON.stringify({ botId, startUrl, maxPages }),
    }),
  websiteIdentity: (botId: string) =>
    call<{ identity: { name: string; purpose: string; sources: number; draftDisplayName: string; draftWelcome: string }; note: string }>(`/c/website-identity?botId=${encodeURIComponent(botId)}`),
  analytics: (botId: string) =>
    call<{ analytics: { totalChats: number; handoffs: number; moderated: number; noAnswers: number; escalations: number; ingests: number; budgetExhausted: number } }>(`/c/analytics?botId=${encodeURIComponent(botId)}`),
  authGoogle: (idToken: string) =>
      call<{ tenantId: string; role: string; requestId?: string; status?: string }>(`/c/auth/google`, {
        method: "POST",
        body: JSON.stringify({ idToken }),
      }),
    inviteMember: (email: string) =>
      call<{ email: string; role: string }>(`/c/members`, {
        method: "POST",
        body: JSON.stringify({ email }),
      }),
  };
}

export type PortalApi = ReturnType<typeof createClient>;
