import type { AuditPage } from "../api/generated/contract/AuditPage";
import { VaultSyncError } from "./sync";

export const MAX_AUDIT_PAGE = 500;

export async function fetchAuditPage(after: number | null, limit: number): Promise<AuditPage> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (after !== null) query.set("after", String(after));
  const response = await fetch(`/v1/audit?${query}`, { credentials: "include" });
  if (!response.ok) throw new VaultSyncError(response.status, null);
  return (await response.json()) as AuditPage;
}
