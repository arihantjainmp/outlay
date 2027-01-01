import { insertAgentAudit } from '../db/agent';
import type { AgentAuditRecord, AuditInterface } from '../domain/agent';

export interface AgentAuditEvent {
  userId: string;
  tokenId: string | null;
  tokenName: string | null;
  interface: AuditInterface;
  action: string;
  toolName?: string | null;
  method?: string | null;
  path?: string | null;
  status: number;
  errorCode?: string | null;
  durationMs?: number | null;
  detail?: Record<string, unknown>;
}

/** Best-effort audit write: never break the caller if auditing fails. */
export async function recordAgentAudit(db: D1Database, event: AgentAuditEvent): Promise<void> {
  try {
    const record: Omit<AgentAuditRecord, 'id'> & { id: string } = {
      id: crypto.randomUUID(),
      userId: event.userId,
      tokenId: event.tokenId,
      tokenName: event.tokenName,
      interface: event.interface,
      action: event.action,
      toolName: event.toolName ?? null,
      method: event.method ?? null,
      path: event.path ?? null,
      status: event.status,
      errorCode: event.errorCode ?? null,
      durationMs: event.durationMs ?? null,
      detail: event.detail ?? {},
      createdAt: Date.now(),
    };
    await insertAgentAudit(db, record);
  } catch (err) {
    console.error(
      JSON.stringify({
        event: 'agent.audit_error',
        error: err instanceof Error ? err.message : String(err),
      }),
    );
  }
}
