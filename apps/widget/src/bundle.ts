/**
 * Bundle entry: `<script src=".../widget.js" data-bot="BOT_ID" data-cdn="..." data-api="..." defer></script>`.
 * Flow: loading -> manifest + status -> ready. Confident local FAQ answers render
 * with no chat/token/LLM call; otherwise a session-bound SSE-less chat request.
 * Every cached answer requires fresh valid status; fail closed past expiry.
 */
import { isStatusValidForFaq, STATUS_TTL_SECONDS, type Manifest, type StatusToken } from "@ragbot/shared";
import { createSession, fetchManifest, fetchStatus, fetchWatermark, fetchWebsiteConfig, postChat, postTranscribe, type WidgetConfig } from "./api.js";
import { evaluateAnswer } from "./gate.js";
import { matchFaq } from "./matcher.js";
import { createWidgetUI, type MicAction } from "./ui.js";
import { bytesToBase64, pickMime, VOICE_MAX_MS, VoiceRecorder } from "./voice.js";

export { matchFaq };

interface BootArgs {
  botId: string;
  cdnBase: string;
  apiBase: string;
  challenge?: string;
}

export function resolveBootArgs(script: HTMLScriptElement): BootArgs | null {
  const params = new URLSearchParams(window.location.search);
  const fromTag = script.dataset.bot;
  const botId = fromTag && fromTag !== "DEMO" ? fromTag : params.get("bot");
  if (!botId) return null;
  const src = new URL(script.src, window.location.href);
  const api = params.get("api") ?? script.dataset.api ?? src.origin.replace("cdn.", "api.");
  // Manifest/status live on the API until a CDN publishes them; defaulting the
  // content base to the API keeps the widget working on any static host with
  // zero rewrite/publish plumbing. An explicit data-cdn (or ?cdn=) still wins.
  const cdn = params.get("cdn") ?? script.dataset.cdn ?? api;
  return { botId, cdnBase: cdn, apiBase: api, challenge: script.dataset.challenge };
}

export async function bootWidget(host: HTMLElement, args: BootArgs): Promise<void> {
  const cfg: WidgetConfig = { cdnBase: args.cdnBase, apiBase: args.apiBase, botId: args.botId };
  let manifest: Manifest;
  let status: StatusToken;
  let sessionToken: string | null = null;

  const ui = createWidgetUI(host, {
    onOpen: () => {},
    onSend: (text) => void handleSend(text),
    onMic: (action) => void handleMic(action),
  });
  ui.setState("loading");
  ui.setMicSupported(pickMime() !== null);

  async function refreshStatus(): Promise<StatusToken> {
    status = await fetchStatus(cfg);
    return status;
  }

  async function handleSend(text: string): Promise<void> {
    ui.addMessage("user", text);
    try {
      await refreshStatus();
    } catch {
      ui.addMessage("notice", "Could not reach the service. Please try again later.");
      return;
    }
    const verdict = evaluateAnswer({ manifest, status, query: text });
    if (verdict.kind === "local") {
      const faq = manifest.faqs.find((f) => f.id === verdict.faqId);
      if (faq) {
        ui.addMessage("bot", faq.a);
        if (faq.contact) ui.addMessage("notice", `Contact: ${faq.contact}`);
        ui.addSuggestions([]);
        return;
      }
    }
    if (verdict.kind === "unavailable") {
      ui.setState("service-unavailable", "This service is currently unavailable.");
      return;
    }
    // Fallback: normal API + token flow (visitor challenge checked server-side).
    try {
      ui.setThinking(true);
      sessionToken ??= await createSession(cfg, {
        publicWidgetId: args.botId,
        origin: window.location.hostname,
        challenge: args.challenge ?? "test-turnstile-pass",
      });
      const res = await postChat(cfg, { sessionToken, message: text });
      ui.addMessage("bot", res.reply);
      ui.addSuggestions(res.suggestions);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (/service-unavailable|suspended|revoked|expired/.test(msg)) {
        ui.setState("service-unavailable", "This service is currently unavailable.");
      } else if (/challenge_required/.test(msg)) {
        ui.addMessage("notice", "Security check failed — please reload the page and try again.");
      } else if (/unauthorized/.test(msg)) {
        ui.addMessage("notice", "Session expired — please reload the page and try again.");
      } else if (/forbidden/.test(msg)) {
        ui.addMessage("notice", "This assistant isn't enabled for this site address.");
      } else if (/not_found/.test(msg)) {
        ui.addMessage("notice", "This assistant is currently unavailable.");
      } else {
        ui.addMessage("notice", "Something went wrong. Please try again.");
      }
      ui.addSuggestions([]);
    } finally {
      ui.setThinking(false);
    }
  }

  let recorder: VoiceRecorder | null = null;
  let recStartedAt = 0;

  async function ensureSession(): Promise<string | null> {
    try {
      await refreshStatus();
    } catch {
      ui.addMessage("notice", "Could not reach the service. Please try again later.");
      return null;
    }
    try {
      sessionToken ??= await createSession(cfg, {
        publicWidgetId: args.botId,
        origin: window.location.hostname,
        challenge: args.challenge ?? "test-turnstile-pass",
      });
      return sessionToken;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "";
      if (/challenge_required/.test(msg)) {
        ui.addMessage("notice", "Security check failed — please reload the page and try again.");
      } else {
        ui.addMessage("notice", "Could not start a session. Please reload and try again.");
      }
      return null;
    }
  }

  function transcribeErrorNotice(msg: string): void {
    if (/forbidden/.test(msg)) {
      ui.addMessage("notice", "Voice input isn't enabled for this bot yet — please type instead.");
    } else if (/quota_exhausted/.test(msg)) {
      ui.addMessage("notice", "Voice budget exhausted — please type instead.");
    } else if (/rate_limited/.test(msg)) {
      ui.addMessage("notice", "Slow down — please try again in a moment.");
    } else if (/transcribe_failed/.test(msg)) {
      ui.addMessage("notice", "Couldn't understand that — try again or type instead.");
    } else if (/too_large/.test(msg)) {
      ui.addMessage("notice", "That clip was too long — keep it under 20 seconds.");
    } else if (/unauthorized/.test(msg)) {
      ui.addMessage("notice", "Session expired — please reload the page and try again.");
    } else {
      ui.addMessage("notice", "Something went wrong. Please try again or type instead.");
    }
  }

  async function handleMic(action: MicAction): Promise<void> {
    if (action === "cancel") {
      recorder?.cancel();
      recorder = null;
      recStartedAt = 0;
      return;
    }
    if (action === "stop") {
      const rec = recorder;
      recorder = null;
      const elapsed = recStartedAt ? Date.now() - recStartedAt : 0;
      recStartedAt = 0;
      if (!rec || !sessionToken) return;
      ui.setThinking(true);
      try {
        const clip = await rec.stop();
        const res = await postTranscribe(cfg, {
          sessionToken,
          botId: args.botId,
          mime: clip.mime,
          audioBase64: bytesToBase64(clip.bytes),
          durationMs: elapsed > 0 ? Math.min(elapsed, 20000) : undefined,
        });
        if (!res.text.trim()) {
          ui.addMessage("notice", "Couldn't hear anything — try again or type instead.");
        } else {
          // M2: transcript lands in the editable composer, never auto-sent.
          ui.setDraft(res.text);
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : "";
        if (msg === "empty-clip") {
          ui.addMessage("notice", "Couldn't hear anything — try again or type instead.");
        } else if (msg === "too-long") {
          ui.addMessage("notice", "That clip was too long — keep it under 20 seconds.");
        } else {
          transcribeErrorNotice(msg);
        }
      } finally {
        ui.setThinking(false);
      }
      return;
    }
    // start
    const mime = pickMime();
    if (!mime) {
      ui.setMicSupported(false);
      ui.setRecording(false);
      ui.addMessage("notice", "Voice recording isn't supported in this browser — please type instead.");
      return;
    }
    const tok = await ensureSession();
    if (!tok) {
      ui.setRecording(false);
      return;
    }
    const rec = new VoiceRecorder(mime);
    recorder = rec;
    try {
      await rec.start(VOICE_MAX_MS, () => void handleMic("stop"));
      recStartedAt = Date.now();
    } catch (err) {
      recorder = null;
      ui.setRecording(false);
      const msg = err instanceof Error ? err.message : "";
      if (msg === "mic-denied") {
        ui.addMessage("notice", "Microphone is blocked — allow access in the browser address bar, or type instead.");
      } else if (msg === "mic-unavailable") {
        ui.addMessage("notice", "No microphone found — please type instead.");
      } else {
        ui.addMessage("notice", "Recording failed — please type instead.");
      }
    }
  }

  let websiteConfig: Awaited<ReturnType<typeof fetchWebsiteConfig>> | null = null;
  let watermark: Awaited<ReturnType<typeof fetchWatermark>> | null = null;
  try {
    [manifest, status] = await Promise.all([fetchManifest(cfg), fetchStatus(cfg)]);
    try { websiteConfig = await fetchWebsiteConfig(cfg); } catch { /* optional */ }
    try { watermark = await fetchWatermark(cfg); } catch { /* optional */ }
  } catch {
    ui.setState("error");
    ui.addMessage("notice", "Could not load the assistant. Please reload.");
    return;
  }
  if (!isStatusValidForFaq(status)) {
    ui.setState("service-unavailable", "This service is currently unavailable.");
    return;
  }
  ui.setState("ready");
  // The mic shows only when the browser can record AND this bot has voice on;
  // anything else keeps the typing-only experience (no dead buttons).
  ui.setMicSupported(pickMime() !== null && websiteConfig?.voiceInput === true);
  // Opens only on click: panel starts minimized, btn expands on click (see ui.ts btn handler).
  if (websiteConfig) ui.applyConfig({ displayName: websiteConfig.displayName, brandColor: websiteConfig.brandColor, placement: websiteConfig.placement });
  ui.setVisible(websiteConfig?.visibility !== false);
  if (websiteConfig?.visibility === false) return;
  ui.setWatermark(watermark);
  // Default welcome for every bot — personalized via advanced config if provider allows
  const defaultWelcome = "Hi 👋 I'm your assistant for this site. Ask me anything about what's on this site.";
  ui.addMessage("bot", websiteConfig?.welcomeMessage ?? defaultWelcome);
  // Conversation starters §6 — grounded in manifest FAQs, not fixed for every client; respects startersEnabled
  if (websiteConfig?.startersEnabled === false) {
    ui.addSuggestions([]);
  } else if (manifest.faqs.length) {
    const starters = manifest.faqs.slice(0, 3).map((f) => f.q);
    ui.addSuggestions(starters);
  }
  // Cached answers go stale: re-check status at least every 15 min (spec §12).
  const timer = window.setInterval(() => {
    void refreshStatus().then((s) => {
      if (!isStatusValidForFaq(s)) {
        ui.setState("service-unavailable", "This service is currently unavailable.");
        window.clearInterval(timer);
      }
    });
  }, STATUS_TTL_SECONDS * 1000);
  // Offline honesty: cached answers may be stale; fail closed past status expiry.
  window.addEventListener("offline", () => {
    ui.addMessage("notice", "You appear to be offline. Answers may be stale; reconnect to refresh.");
  });
  window.addEventListener("online", () => {
    ui.addMessage("notice", "Back online — refreshing status.");
    void refreshStatus();
  });
}

function autoBoot(): void {
  const script = document.currentScript as HTMLScriptElement | null;
  if (!script) return;
  const args = resolveBootArgs(script);
  if (!args) return;
  const host = document.createElement("div");
  host.id = "ragbot-widget";
  document.body.appendChild(host);
  void bootWidget(host, args);
}

if (typeof document !== "undefined" && document.currentScript) {
  autoBoot();
}
