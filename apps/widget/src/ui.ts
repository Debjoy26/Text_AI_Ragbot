/**
 * Shadow-DOM chat UI: loading/ready/error/offline/minimized/expanded/service-unavailable.
 * WCAG-minded: labelled controls, aria-live answers, Esc closes, visible focus, reduced motion.
 */

export type PanelState =
  | "loading"
  | "ready"
  | "error"
  | "offline"
  | "minimized"
  | "expanded"
  | "service-unavailable";

export type MicAction = "start" | "stop" | "cancel";

export interface WidgetCallbacks {
  onOpen: () => void;
  onSend: (text: string) => void;
  onMic: (action: MicAction) => void;
}

const CSS = `
:host { all: initial; }
.rb-btn { all: unset; position: fixed; right: calc(20px + env(safe-area-inset-right, 0px)); bottom: calc(20px + env(safe-area-inset-bottom, 0px)); width: 56px; height: 56px;
  border-radius: 50%; background: #1d4ed8; color: #fff; font: 600 24px/1 system-ui;
  display: flex; align-items: center; justify-content: center; cursor: pointer; z-index: 2147483000; }
.rb-btn:focus-visible { outline: 3px solid #93c5fd; outline-offset: 2px; }
.rb-panel { position: fixed; right: calc(20px + env(safe-area-inset-right, 0px)); bottom: calc(88px + env(safe-area-inset-bottom, 0px)); width: min(360px, calc(100vw - 40px));
  height: min(520px, calc(100dvh - 120px)); background: #fff; color: #111;
  border: 1px solid #d1d5db; border-radius: 12px; display: flex; flex-direction: column;
  font: 14px/1.45 system-ui, sans-serif; z-index: 2147483000; overflow: hidden; }
.rb-panel:not([data-state="expanded"]) { display: none; }
@media (max-width: 480px) {
  .rb-btn { bottom: calc(16px + env(safe-area-inset-bottom, 0px)) !important; width: 52px; height: 52px; }
  .rb-panel { right: calc(16px + env(safe-area-inset-right, 0px)) !important; left: calc(16px + env(safe-area-inset-left, 0px)) !important; width: auto !important; bottom: calc(80px + env(safe-area-inset-bottom, 0px)) !important; height: min(70dvh, 520px); border-radius: 14px; }
}
.rb-head { padding: 10px 12px; background: #1d4ed8; color: #fff; font-weight: 600;
  display: flex; justify-content: space-between; align-items: center; }
.rb-head button { all: unset; cursor: pointer; padding: 4px 8px; border-radius: 6px; }
.rb-head button:focus-visible { outline: 2px solid #fff; }
.rb-list { flex: 1; overflow-y: auto; padding: 10px 12px; display: flex; flex-direction: column; gap: 8px; }
.rb-msg { padding: 8px 10px; border-radius: 8px; max-width: 85%; white-space: pre-wrap; word-break: break-word; }
.rb-msg[data-from="bot"] { background: #f3f4f6; align-self: flex-start; }
.rb-msg[data-from="user"] { background: #dbeafe; align-self: flex-end; }
.rb-msg[data-from="notice"] { background: #fef3c7; align-self: center; font-size: 13px; }
.rb-msg strong { font-weight: 700; }
.rb-bullet { display: flex; gap: 6px; margin: 2px 0; }
.rb-bullet::before { content: "•"; flex-shrink: 0; }
.rb-form { display: flex; gap: 8px; padding: 10px 12px; border-top: 1px solid #e5e7eb; }
.rb-form input { flex: 1; min-width: 0; padding: 8px; border: 1px solid #d1d5db; border-radius: 8px; font: inherit; font-size: 16px; }
.rb-form button { padding: 8px 12px; border: 0; border-radius: 8px; background: #1d4ed8; color: #fff; cursor: pointer; flex-shrink: 0; }
.rb-mic[data-recording="1"] { background: #dc2626; }
.rb-micCancel { background: #6b7280 !important; }
.rb-rec { font-size: 12px; color: #dc2626; padding: 0 12px 4px; display: none; }
.rb-rec[data-on="1"] { display: block; }
.rb-form button:focus-visible, .rb-form input:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 1px; }
.rb-suggestions { display: flex; flex-wrap: wrap; gap: 6px; padding: 4px 0 2px; }
.rb-sug { padding: 6px 10px; border: 1px solid #d1d5db; border-radius: 16px; background: #f8fafc; color: #1e293b; font: 13px/1 system-ui; cursor: pointer; }
.rb-sug:focus-visible { outline: 2px solid #1d4ed8; outline-offset: 1px; }
.rb-sug:hover { background: #eef2ff; }
.rb-watermark { font-size: 11px; color: #64748b; text-align: center; padding: 6px; border-top: 1px solid #e5e7eb; background: #f8fafc; }
.rb-watermark a { color: #1d4ed8; text-decoration: none; }
.rb-watermark a:hover { text-decoration: underline; }
@media (max-width: 480px) {
  .rb-msg { max-width: 92%; }
  .rb-sug { padding: 8px 12px; font-size: 14px; }
}
@media (prefers-reduced-motion: reduce) { .rb-panel, .rb-btn { transition: none; } }
`;

export interface WidgetUI {
  root: ShadowRoot;
  setState: (s: PanelState, notice?: string) => void;
  addMessage: (from: "bot" | "user" | "notice", text: string) => void;
  addSuggestions: (suggestions: string[]) => void;
  setThinking: (on: boolean) => void;
  /** Hide the mic on browsers without recording support. */
  setMicSupported: (supported: boolean) => void;
  /** Bundle-driven recording state (rollback on start failure, auto-stop). */
  setRecording: (on: boolean) => void;
  /** M2: transcript lands in the editable composer, never auto-sent. */
  setDraft: (text: string) => void;
  applyConfig: (cfg: { displayName?: string | null; brandColor?: string | null; placement?: string | null }) => void;
  setVisible: (visible: boolean) => void;
  setWatermark: (w: { text: string; link: string | null } | null) => void;
  destroy: () => void;
}

/**
 * Minimal safe markdown for bot bubbles: **bold** + "- " bullets + line breaks.
 * Escapes all HTML first so retrieved site content can never inject markup.
 * Generic — no per-site-type hardcoding.
 */
export function renderRichText(raw: string): string {
  const esc = raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
  const bolded = esc.replace(/\*\*([^*][^*]*?)\*\*/g, "<strong>$1</strong>");
  const lines = bolded.split(/\r?\n/);
  return lines
    .map((line) => {
      const bullet = line.match(/^\s*[-•]\s+(.*)$/);
      if (bullet) return `<div class="rb-bullet"><span>${bullet[1]}</span></div>`;
      if (!line.trim()) return `<div style="height:6px"></div>`;
      return `${line}<br>`;
    })
    .join("");
}

export function createWidgetUI(host: HTMLElement, cb: WidgetCallbacks): WidgetUI {
  const root = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = CSS;
  root.appendChild(style);

  const btn = document.createElement("button");
  btn.className = "rb-btn";
  btn.setAttribute("aria-label", "Open chat");
  btn.textContent = "💬";
  root.appendChild(btn);

  const panel = document.createElement("div");
  panel.className = "rb-panel";
  panel.setAttribute("data-state", "minimized");
  panel.setAttribute("role", "dialog");
  panel.setAttribute("aria-label", "Support chat");
  panel.innerHTML = `
    <div class="rb-head"><span>RAGbot</span><button type="button" aria-label="Minimize chat">–</button></div>
    <div class="rb-list" aria-live="polite"></div>
    <div class="rb-rec" data-on="0" role="status">● Recording… tap stop when done</div>
    <form class="rb-form"><button type="button" class="rb-mic" aria-label="Record voice message">🎤</button><button type="button" class="rb-micCancel" aria-label="Cancel recording" style="display:none">✕</button><input type="text" aria-label="Your message" placeholder="Ask a question…" /><button type="submit">Send</button></form>
    <div class="rb-watermark" style="display:none"></div>`;
  root.appendChild(panel);

  const list = panel.querySelector(".rb-list") as HTMLElement;
  const form = panel.querySelector(".rb-form") as HTMLFormElement;
  const input = panel.querySelector("input") as HTMLInputElement;
  const minBtn = panel.querySelector(".rb-head button") as HTMLButtonElement;
  const micBtn = panel.querySelector(".rb-mic") as HTMLButtonElement;
  const micCancel = panel.querySelector(".rb-micCancel") as HTMLButtonElement;
  const recNote = panel.querySelector(".rb-rec") as HTMLElement;
  let recording = false;

  const setRecordingUI = (on: boolean) => {
    recording = on;
    micBtn.setAttribute("data-recording", on ? "1" : "0");
    micBtn.textContent = on ? "⏹" : "🎤";
    micBtn.setAttribute("aria-label", on ? "Stop recording" : "Record voice message");
    micCancel.style.display = on ? "" : "none";
    recNote.setAttribute("data-on", on ? "1" : "0");
    input.disabled = on;
    input.placeholder = on ? "Listening…" : "Ask a question…";
    if (!on) input.focus();
  };

  btn.addEventListener("click", () => {
    panel.setAttribute("data-state", "expanded");
    btn.setAttribute("aria-label", "Chat open");
    cb.onOpen();
    input.focus();
  });
  const minimize = () => {
    // Never capture in the background: minimizing cancels an active clip.
    if (recording) {
      setRecordingUI(false);
      cb.onMic("cancel");
    }
    panel.setAttribute("data-state", "minimized");
    btn.setAttribute("aria-label", "Open chat");
  };
  minBtn.addEventListener("click", minimize);
  panel.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      minimize();
      btn.focus();
    }
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    input.value = "";
    cb.onSend(text);
  });
  micBtn.addEventListener("click", () => {
    if (recording) {
      setRecordingUI(false);
      cb.onMic("stop");
    } else {
      setRecordingUI(true);
      cb.onMic("start");
    }
  });
  micCancel.addEventListener("click", () => {
    if (!recording) return;
    setRecordingUI(false);
    cb.onMic("cancel");
  });

  return {
    root,
    setState: (s, notice) => {
      panel.setAttribute("data-state", s);
      if (s === "service-unavailable") {
        const div = document.createElement("div");
        div.className = "rb-msg";
        div.setAttribute("data-from", "notice");
        div.textContent = notice ?? "This service is currently unavailable.";
        list.appendChild(div);
      }
    },
    addMessage: (from, text) => {
      const div = document.createElement("div");
      div.className = "rb-msg";
      div.setAttribute("data-from", from);
      // Visitors see formatted bubbles; user text stays plain. Bot/notice text
      // allows only **bold** + "- " bullets — everything else is escaped.
      if (from === "user") {
        div.textContent = text;
      } else {
        div.innerHTML = renderRichText(text);
      }
      list.appendChild(div);
      list.scrollTop = list.scrollHeight;
    },
    addSuggestions: (suggestions) => {
      const prev = list.querySelector(".rb-suggestions");
      if (prev) prev.remove();
      if (!suggestions.length) return;
      const wrap = document.createElement("div");
      wrap.className = "rb-suggestions";
      wrap.setAttribute("role", "group");
      wrap.setAttribute("aria-label", "Suggested questions");
      for (const q of suggestions.slice(0, 4)) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "rb-sug";
        btn.textContent = q;
        btn.addEventListener("click", () => cb.onSend(q));
        wrap.appendChild(btn);
      }
      list.appendChild(wrap);
      list.scrollTop = list.scrollHeight;
    },
    setMicSupported: (supported) => {
      micBtn.style.display = supported ? "" : "none";
    },
    setRecording: (on) => {
      setRecordingUI(on);
    },
    setDraft: (text) => {
      input.value = text;
      input.focus();
    },
    setThinking: (on) => {
      const existing = list.querySelector('[data-thinking="1"]');
      if (on && !existing) {
        const div = document.createElement("div");
        div.className = "rb-msg";
        div.setAttribute("data-from", "bot");
        div.setAttribute("data-thinking", "1");
        div.textContent = "…";
        list.appendChild(div);
      } else if (!on && existing) {
        existing.remove();
      }
    },
    applyConfig: (cfg) => {
      if (cfg.displayName) {
        const head = panel.querySelector(".rb-head span") as HTMLElement | null;
        if (head) head.textContent = cfg.displayName;
      }
      if (cfg.brandColor && /^#[0-9a-fA-F]{6}$/.test(cfg.brandColor)) {
        btn.style.background = cfg.brandColor;
        const head = panel.querySelector(".rb-head") as HTMLElement | null;
        if (head) head.style.background = cfg.brandColor;
      }
      // Placement is explicit only: bottom-right (default) or bottom-left.
      if (cfg.placement === "bottom-left") {
        btn.style.right = "auto";
        btn.style.left = "20px";
        panel.style.right = "auto";
        panel.style.left = "20px";
      } else {
        btn.style.right = "20px";
        btn.style.left = "auto";
        panel.style.right = "20px";
        panel.style.left = "auto";
      }
    },
    setVisible: (visible) => {
      btn.style.display = visible ? "flex" : "none";
      if (!visible) panel.setAttribute("data-state", "minimized");
    },
    setWatermark: (w) => {
      const el = panel.querySelector(".rb-watermark") as HTMLElement | null;
      if (!el) return;
      if (!w || !w.text) { el.style.display = "none"; el.textContent = ""; return; }
      el.style.display = "block";
      el.textContent = "";
      if (w.link) {
        const a = document.createElement("a");
        a.href = w.link;
        a.target = "_blank";
        a.rel = "noopener";
        a.textContent = w.text;
        el.appendChild(a);
      } else {
        el.textContent = w.text;
      }
    },
    destroy: () => host.remove(),
  };
}
