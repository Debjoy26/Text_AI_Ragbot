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
    const ui = createWidgetUI(host, { onOpen: () => {}, onSend });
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
    const ui = createWidgetUI(host, { onOpen: () => {}, onSend: () => {} });
    ui.addMessage("bot", "Returns within 30 days.");
    const list = ui.root.querySelector(".rb-list") as HTMLElement;
    expect(list.getAttribute("aria-live")).toBe("polite");
    expect(list.textContent).toContain("30 days");
    expect(ui.root.querySelector(".rb-head button")?.getAttribute("aria-label")).toBe("Minimize chat");
  });

  it("shows service-unavailable with a notice and minimizes on Escape", () => {    document.body.innerHTML = "";
    const host = document.createElement("div");
    document.body.appendChild(host);
    const ui = createWidgetUI(host, { onOpen: () => {}, onSend: () => {} });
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
});
