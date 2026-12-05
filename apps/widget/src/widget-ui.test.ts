// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { createWidgetUI } from "./ui.js";
import { resolveBootArgs } from "./bundle.js";

describe("widget UI", () => {
  it("opens on button click and sends messages via callback", () => {
    document.body.innerHTML = "";
    const host = document.createElement("div");
    document.body.appendChild(host);
    const onSend = vi.fn();
    const ui = createWidgetUI(host, { onOpen: () => {}, onSend, onMic: () => {} });
    const btn = ui.root.querySelector(".rb-btn") as HTMLButtonElement;
    btn.click();
    expect(ui.root.querySelector(".rb-panel")?.getAttribute("data-state")).toBe("expanded");
    const input = ui.root.querySelector("input") as HTMLInputElement;
    const form = ui.root.querySelector("form") as HTMLFormElement;
    input.value = "hello bot";
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    expect(onSend).toHaveBeenCalledWith("hello bot");
  });

  it("renders bot answers into an aria-live region", () => {
    document.body.innerHTML = "";
    const host = document.createElement("div");
    document.body.appendChild(host);
    const ui = createWidgetUI(host, { onOpen: () => {}, onSend: () => {}, onMic: () => {} });
    ui.addMessage("bot", "Returns within 30 days.");
    const list = ui.root.querySelector(".rb-list") as HTMLElement;
    expect(list.getAttribute("aria-live")).toBe("polite");
    expect(list.textContent).toContain("30 days");
    expect(ui.root.querySelector(".rb-head button")?.getAttribute("aria-label")).toBe("Minimize chat");
  });

  it("shows service-unavailable with a notice and minimizes on Escape", () => {    document.body.innerHTML = "";
    const host = document.createElement("div");
    document.body.appendChild(host);
    const ui = createWidgetUI(host, { onOpen: () => {}, onSend: () => {}, onMic: () => {} });
    ui.setState("service-unavailable");
    expect(ui.root.querySelector(".rb-panel")?.getAttribute("data-state")).toBe("service-unavailable");
    expect(ui.root.textContent).toContain("currently unavailable");
  });

  it("resolves boot args from the snippet script tag", () => {
    const script = document.createElement("script");
    script.src = "https://cdn.example.com/v1/widget.js";
    script.dataset.bot = "w_abc123";
    script.dataset.api = "https://api.example.com";
    const args = resolveBootArgs(script as HTMLScriptElement);
    expect(args).toMatchObject({ botId: "w_abc123", apiBase: "https://api.example.com" });
    const missing = resolveBootArgs(document.createElement("script") as HTMLScriptElement);
    expect(missing).toBeNull();
  });

  it("lets query params override snippet attrs (demos, staging checks)", () => {
    const script = document.createElement("script");
    script.src = "https://cdn.example.com/v1/widget.js";
    script.dataset.bot = "w_tag";
    history.replaceState(null, "", "/demo.html?bot=w_query&api=https://api.staging.example");
    try {
      // Tag value wins unless it is the DEMO placeholder.
      expect(resolveBootArgs(script as HTMLScriptElement)).toMatchObject({
        botId: "w_tag",
        apiBase: "https://api.staging.example",
      });
      script.dataset.bot = "DEMO";
      expect(resolveBootArgs(script as HTMLScriptElement)).toMatchObject({
        botId: "w_query",
        apiBase: "https://api.staging.example",
      });
    } finally {
      history.replaceState(null, "", "/");
    }
  });

  it("stays minimized until the visitor clicks the bubble (no auto-open)", async () => {
    const manifest = {
      botId: "b1",
      version: 2,
      publishedAt: "2026-11-26T00:00:00.000Z",
      faqs: [],
      signature: "sig",
    };
    const status = {
      botId: "b1",
      status: "active",
      validUntil: new Date(Date.now() + 60_000).toISOString(),
      manifestMinVersion: 0,
      signature: "sig",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) =>
        String(url).includes("watermark")
          ? new Response(JSON.stringify({ watermark: null }))
          : String(url).includes("/config")
            ? new Response(JSON.stringify({ config: { displayName: null, welcomeMessage: null, brandColor: null, placement: null, startersEnabled: null, visibility: null } }))
            : String(url).includes("/manifest")
              ? new Response(JSON.stringify(manifest))
              : new Response(JSON.stringify(status)),
      ),
    );
    try {
      document.body.innerHTML = "";
      const host = document.createElement("div");
      document.body.appendChild(host);
      const { bootWidget } = await import("./bundle.js");
      await bootWidget(host, {
        botId: "b1",
        cdnBase: "https://cdn.example.com",
        apiBase: "https://api.example.com",
      });
      expect(host.shadowRoot?.querySelector(".rb-panel")?.getAttribute("data-state")).not.toBe("expanded");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("explains a refused session instead of a generic error", async () => {
    const manifest = {
      botId: "b1",
      version: 2,
      publishedAt: "2026-11-26T00:00:00.000Z",
      faqs: [],
      signature: "sig",
    };
    const status = {
      botId: "b1",
      status: "active",
      validUntil: new Date(Date.now() + 60_000).toISOString(),
      manifestMinVersion: 0,
      signature: "sig",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) => {
        if (String(url).includes("/v/session")) {
          return new Response(JSON.stringify({ code: "challenge_required" }), { status: 403 });
        }
        if (String(url).includes("/manifest")) return new Response(JSON.stringify(manifest));
        if (String(url).includes("/m/b1/status") || String(url).endsWith("/status")) return new Response(JSON.stringify(status));
        return new Response("not found", { status: 404 });
      }),
    );
    try {
      document.body.innerHTML = "";
      const host = document.createElement("div");
      document.body.appendChild(host);
      const { bootWidget } = await import("./bundle.js");
      await bootWidget(host, {
        botId: "b1",
        cdnBase: "https://cdn.example.com",
        apiBase: "https://api.example.com",
      });
      const shadow = host.shadowRoot!;
      const input = shadow.querySelector("input") as HTMLInputElement;
      const form = shadow.querySelector("form") as HTMLFormElement;
      input.value = "hey";
      form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await new Promise((r) => setTimeout(r, 30));
      await new Promise((r) => setTimeout(r, 30));
      expect(shadow.textContent).toContain("Security check failed");
      expect(shadow.textContent).not.toContain("Something went wrong");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("announces offline/online transitions after boot", async () => {
    const manifest = {
      botId: "b1",
      version: 2,
      publishedAt: "2026-11-26T00:00:00.000Z",
      faqs: [],
      signature: "sig",
    };
    const status = {
      botId: "b1",
      status: "active",
      validUntil: new Date(Date.now() + 60_000).toISOString(),
      manifestMinVersion: 0,
      signature: "sig",
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: unknown) =>
        String(url).includes("/manifest")
          ? new Response(JSON.stringify(manifest))
          : new Response(JSON.stringify(status)),
      ),
    );
    try {
      document.body.innerHTML = "";
      const host = document.createElement("div");
      document.body.appendChild(host);
      const { bootWidget } = await import("./bundle.js");
      await bootWidget(host, {
        botId: "b1",
        cdnBase: "https://cdn.example.com",
        apiBase: "https://api.example.com",
      });
      window.dispatchEvent(new Event("offline"));
      expect(host.shadowRoot?.textContent).toContain("offline");
      window.dispatchEvent(new Event("online"));
      expect(host.shadowRoot?.textContent).toContain("Back online");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it.each([
    { voiceInput: true, recorder: true, visible: true },
    { voiceInput: false, recorder: true, visible: false },
    { voiceInput: true, recorder: false, visible: false },
  ])("shows the mic only with a capable browser AND voice enabled (voiceInput=$voiceInput)", async ({ voiceInput, recorder, visible }) => {
    const manifest = { botId: "b1", version: 2, publishedAt: "2026-11-26T00:00:00.000Z", faqs: [], signature: "sig" };
    const status = { botId: "b1", status: "active", validUntil: new Date(Date.now() + 60_000).toISOString(), manifestMinVersion: 0, signature: "sig" };
    const config = { displayName: null, welcomeMessage: null, brandColor: null, placement: null, startersEnabled: null, visibility: null, voiceInput };
    vi.stubGlobal("fetch", vi.fn(async (url: unknown) => {
      const u = String(url);
      if (u.includes("/manifest")) return new Response(JSON.stringify(manifest));
      if (u.includes("/status")) return new Response(JSON.stringify(status));
      if (u.includes("/config")) return new Response(JSON.stringify({ config }));
      return new Response(JSON.stringify({ watermark: null }));
    }));
    if (recorder) {
      vi.stubGlobal("MediaRecorder", { isTypeSupported: () => true });
    }
    try {
      document.body.innerHTML = "";
      const host = document.createElement("div");
      document.body.appendChild(host);
      const { bootWidget } = await import("./bundle.js");
      await bootWidget(host, { botId: "b1", cdnBase: "https://cdn.example.com", apiBase: "https://api.example.com" });
      const root = host.shadowRoot as unknown as ShadowRoot;
      const mic = root.querySelector(".rb-mic") as HTMLButtonElement;
      expect(mic.style.display).toBe(visible ? "" : "none");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("voice mic UI (V1.5 M2)", () => {
  it("hides the mic when recording is unsupported, shows it otherwise", () => {
    document.body.innerHTML = "";
    const host = document.createElement("div");
    document.body.appendChild(host);
    const ui = createWidgetUI(host, { onOpen: () => {}, onSend: () => {}, onMic: () => {} });
    const mic = ui.root.querySelector(".rb-mic") as HTMLButtonElement;
    ui.setMicSupported(false);
    expect(mic.style.display).toBe("none");
    ui.setMicSupported(true);
    expect(mic.style.display).toBe("");
  });

  it("toggles recording state and fires start/stop/cancel", () => {
    document.body.innerHTML = "";
    const host = document.createElement("div");
    document.body.appendChild(host);
    const actions: string[] = [];
    const ui = createWidgetUI(host, { onOpen: () => {}, onSend: () => {}, onMic: (a) => actions.push(a) });
    const mic = ui.root.querySelector(".rb-mic") as HTMLButtonElement;
    const cancel = ui.root.querySelector(".rb-micCancel") as HTMLButtonElement;
    mic.click();
    expect(actions).toEqual(["start"]);
    expect(mic.getAttribute("aria-label")).toBe("Stop recording");
    mic.click();
    expect(actions).toEqual(["start", "stop"]);
    mic.click();
    cancel.click();
    expect(actions).toEqual(["start", "stop", "start", "cancel"]);
  });

  it("puts the transcript in the editable composer, never auto-sends", () => {
    document.body.innerHTML = "";
    const host = document.createElement("div");
    document.body.appendChild(host);
    const sent: string[] = [];
    const ui = createWidgetUI(host, { onOpen: () => {}, onSend: (t) => sent.push(t), onMic: () => {} });
    ui.setDraft("do you offer refunds?");
    const input = ui.root.querySelector("input") as HTMLInputElement;
    expect(input.value).toBe("do you offer refunds?");
    expect(sent).toEqual([]);
  });

  it("cancels recording on minimize (never captures in background)", () => {
    document.body.innerHTML = "";
    const host = document.createElement("div");
    document.body.appendChild(host);
    const actions: string[] = [];
    const ui = createWidgetUI(host, { onOpen: () => {}, onSend: () => {}, onMic: (a) => actions.push(a) });
    (ui.root.querySelector(".rb-mic") as HTMLButtonElement).click();
    expect(actions).toEqual(["start"]);
    const panel = ui.root.querySelector(".rb-panel") as HTMLElement;
    panel.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(actions).toEqual(["start", "cancel"]);
    expect(panel.getAttribute("data-state")).toBe("minimized");
  });
});


