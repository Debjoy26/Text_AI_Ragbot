import { describe, expect, it } from "vitest";
import {
  detectEscalationSignal,
  ESCALATION_THRESHOLD,
  handoffMessage,
  SessionEscalation,
} from "./escalation.js";

describe("escalation detection", () => {
  it("spots explicit handoff requests", () => {
    expect(detectEscalationSignal("I want to talk to a human please")).toBe("explicit");
    expect(detectEscalationSignal("Can you call me back?")).toBe("explicit");
    expect(detectEscalationSignal("This is urgent, get me support")).toBe("explicit");
    expect(detectEscalationSignal("CONNECT ME TO AN AGENT")).toBe("explicit");
  });
  it("spots frustration without flagging normal questions", () => {
    expect(detectEscalationSignal("this is useless, nothing works")).toBe("frustrated");
    expect(detectEscalationSignal("I'm so frustrated with this")).toBe("frustrated");
    expect(detectEscalationSignal("what are your opening hours?")).toBe("none");
    expect(detectEscalationSignal("do you offer refunds within 30 days")).toBe("none");
    expect(detectEscalationSignal("where is your office located")).toBe("none");
  });
  it("threshold is 2", () => {
    expect(ESCALATION_THRESHOLD).toBe(2);
  });
  it("builds handoff text with or without a contact", () => {
    const withContact = handoffMessage("help@example.com, +91-90000-00000");
    expect(withContact).toContain("help@example.com, +91-90000-00000");
    const without = handoffMessage(null);
    expect(without).not.toContain("null");
    expect(without.length).toBeGreaterThan(0);
  });
});

describe("session severity counters", () => {
  it("accumulates, expires, resets, and stays bounded", () => {
    const s = new SessionEscalation(2, 60_000);
    expect(s.add("a")).toBe(1);
    expect(s.add("a")).toBe(2);
    s.reset("a");
    expect(s.add("a")).toBe(1);
    const old = Date.now() - 120_000;
    s.add("b", old);
    expect(s.add("b")).toBe(1);
    s.add("x");
    s.add("y");
    s.add("z");
    expect(s.size).toBeLessThanOrEqual(2);
  });
});
