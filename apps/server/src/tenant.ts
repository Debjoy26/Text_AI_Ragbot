/** Tenant context — server-derived only, never trusted from client input. */

export interface RequestContext {
  tenantId: string | null;
  actor: string;
  role: "visitor" | "client" | "provider" | "system";
  /** Client team role (Owner-only gates members/origins/grants). Set from verified session. */
  clientRole?: "owner" | "member";
}

export function requireTenant(ctx: RequestContext): string {
  if (!ctx.tenantId) throw Object.assign(new Error("tenant required"), { statusCode: 403 });
  return ctx.tenantId;
}

/** In-memory audit sink for P0; PG audit_log (migration 001) is the durable store from P1. */
export const MAX_AUDIT_EVENTS = 10_000;
export const auditEvents: Array<{
  at: string;
  actor: string;
  action: string;
  entity: string;
  tenantId: string | null;
  reason?: string;
}> = [];

/**
 * Optional durable sink. The backend attaches a fire-and-forget PG writer on
 * boot (`attachAuditPersister`); without PG this stays null and audit is
 * memory-only. Never throws — logging must never break serving.
 */
let auditPersister: ((e: { actor: string; action: string; entity: string; tenantId: string | null; reason?: string }) => void) | null = null;

export function setAuditPersister(
  fn: ((e: { actor: string; action: string; entity: string; tenantId: string | null; reason?: string }) => void) | null,
): void {
  auditPersister = fn;
}

export function audit(
  ctx: RequestContext,
  action: string,
  entity: string,
  reason?: string,
): void {
  const entry = {
    at: new Date().toISOString(),
    actor: ctx.actor,
    action,
    entity,
    tenantId: ctx.tenantId,
    reason,
  };
  auditEvents.push(entry);
  while (auditEvents.length > MAX_AUDIT_EVENTS) auditEvents.shift();
  if (auditPersister) {
    try {
      auditPersister(entry);
    } catch {
      // Logging failures are non-fatal by design.
    }
  }
}
