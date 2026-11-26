import { describe, expect, it } from "vitest";
import { MemoryEmailSink } from "./index.js";

describe("memory email sink", () => {
  it("records notices without delivery", async () => {
    const sink = new MemoryEmailSink();
    await sink.send({ to: "a@x.com", subject: "s", body: "b" });
    expect(sink.to("a@x.com")).toHaveLength(1);
    expect(sink.to("b@x.com")).toHaveLength(0);
  });
});
