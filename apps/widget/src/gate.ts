import { isStatusValidForFaq, type Manifest, type StatusToken } from "@ragbot/shared";
import { matchFaq } from "./matcher.js";

/**
 * Pure widget answer gate (docs/WIDGET_SPEC.md §5):
 * - non-active or expired status => service-unavailable (fail closed, no offline extension)
 * - stale manifest (version < min) => fall back to the API (server is authoritative)
 * - confident match => approved local answer with no chat/token/LLM call
 * - miss or ambiguity => fall back to the API
 */
export type WidgetVerdict =
  | { kind: "local"; faqId: string }
  | { kind: "fallback" }
  | { kind: "unavailable"; reason: string };

export function evaluateAnswer(args: {
  manifest: Manifest;
  status: StatusToken;
  query: string;
  now?: Date;
}): WidgetVerdict {
  if (args.status.status !== "active") {
    return { kind: "unavailable", reason: `bot ${args.status.status}` };
  }
  if (!isStatusValidForFaq(args.status, args.now ?? new Date())) {
    return { kind: "unavailable", reason: "status expired" };
  }
  if (args.manifest.version < args.status.manifestMinVersion) {
    return { kind: "fallback" };
  }
  const verdict = matchFaq(
    args.query,
    args.manifest.faqs.map((f) => ({ id: f.id, q: f.q })),
  );
  if (verdict.kind === "hit") return { kind: "local", faqId: verdict.faqId };
  return { kind: "fallback" };
}
