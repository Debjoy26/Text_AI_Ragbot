import { describe, expect, it } from "vitest";
import { MemoryEmailSink } from "@ragbot/email";
import { Backend } from "./backend.js";
import { runExpiry } from "./jobs.js";
import { createStores, provisionBot } from "../bots/store.js";
import { UsageLedger } from "./usage.js";

const TID = "11111111-1111-1111-1111-111111111111";

function setup(endAt: Date, now: Date) {
  const stores = createStores();
  stores.accounts.set(TID, {
    id: "a1",
    tenantId: TID,
    createdAt: "2026-11-26T00:00:00.000Z",
    profile: {
      primaryEmail: "owner@example.com",
      orgName: null,
      industry: null,
      websiteUrls: ["https://example.com"],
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
      termsVersion: "v1",
      termsAcceptedAt: "2026-11-26T00:00:00.000Z",
    },
  });
  const { botId } = provisionBot(stores, TID, "starter");
  const sub = stores.subscriptions.get(botId)!;
  sub.endAt = endAt.toISOString();
  const sink = new MemoryEmailSink();
  const backend = new Backend(stores, new UsageLedger(), sink);
  return { stores, sink, backend, botId, now };
}

describe("scheduled expiry (jobs)", () => {
  it("expires past-due bots with tombstone + notice, once", async () => {
    const now = new Date("2026-12-02T00:00:00.000Z");
    const { stores, sink, backend, botId } = setup(new Date("2026-12-01T00:00:00.000Z"), now);
    const r1 = await runExpiry({ stores, backend, mailer: sink, manifests: { tombstone: () => {} }, now: () => now });
    expect(r1.expired).toEqual([botId]);
    expect(stores.subscriptions.get(botId)!.status).toBe("expired");
    expect(stores.bots.get(botId)!.status).toBe("expired");
    expect(sink.to("owner@example.com").length).toBe(1);
    const r2 = await runExpiry({ stores, backend, mailer: sink, manifests: { tombstone: () => {} }, now: () => now });
    expect(r2.expired).toEqual([]);
    expect(sink.to("owner@example.com").length).toBe(1);
  });

  it("sends 7d then 1d notices without duplicates", async () => {
    const t0 = new Date("2026-11-24T00:00:00.000Z");
    const { stores, sink, backend } = setup(new Date("2026-12-01T00:00:00.000Z"), t0);
    const noop = { tombstone: () => {} };
    const r1 = await runExpiry({ stores, backend, mailer: sink, manifests: noop, now: () => t0 });
    expect(r1.notified7d).toHaveLength(1);
    const r1b = await runExpiry({ stores, backend, mailer: sink, manifests: noop, now: () => t0 });
    expect(r1b.notified7d).toHaveLength(0);
    const t1 = new Date("2026-11-30T12:00:00.000Z");
    const r2 = await runExpiry({ stores, backend, mailer: sink, manifests: noop, now: () => t1 });
    expect(r2.notified1d).toHaveLength(1);
    expect(sink.sent).toHaveLength(2);
  });

  it("purge records a tombstone on expiry", async () => {
    const now = new Date("2026-12-02T00:00:00.000Z");
    const { stores, sink, backend, botId } = setup(new Date("2026-12-01T00:00:00.000Z"), now);
    const purged: string[] = [];
    await runExpiry({
      stores,
      backend,
      mailer: sink,
      manifests: { tombstone: (b: string, s: string) => purged.push(`tombstone:${b}:${s}`) },
      now: () => now,
    });
    expect(purged).toContain(`tombstone:${botId}:expired`);
  });
});
