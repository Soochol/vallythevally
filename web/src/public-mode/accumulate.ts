import type { AccumulateLeaseView } from "../api/generated/contract/AccumulateLeaseView";
import type { AccumulateRule } from "../api/generated/contract/AccumulateRule";
import type { AccumulateRunRecord } from "../api/generated/contract/AccumulateRunRecord";
import type { AccumulateRunReply } from "../api/generated/contract/AccumulateRunReply";
import type { SignedAccumulateRule } from "../api/generated/contract/SignedAccumulateRule";
import type { StoredDocument } from "../api/generated/contract/StoredDocument";
import { ApiRequestError, getJson, putJson, responseError, sendNoContent } from "../api/http";
import { bindDeviceKey, type DeviceSigner } from "../feed/ticket";
import { signAccumulateRule } from "../gateway/signing";

export const LEASE_DAY_CHOICES = [7, 30, 90] as const;
export const RULE_DAY_CHOICES = [30, 90, 180, 365] as const;
export const RUNS_POLL_MS = 60_000;
const DAY_MS = 86_400_000;

const json = { "Content-Type": "application/json" };

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) throw await responseError(response);
  return (await response.json()) as T;
}

export interface StoredRule {
  readonly version: number;
  readonly signed: SignedAccumulateRule;
}

export async function fetchRules(): Promise<StoredRule[]> {
  const documents = await getJson<StoredDocument[]>("/v1/documents/accumulate_rules");
  return documents.filter((document) => !document.deleted && document.body !== null).map((document) => ({ version: Number(document.version), signed: document.body as SignedAccumulateRule }));
}

export async function saveRule(signer: DeviceSigner, rule: AccumulateRule, signedAtMs: number, readVersion = 0, bind: (signer: DeviceSigner) => Promise<void> = (device) => bindDeviceKey(device, fetch, Date.now)): Promise<void> {
  const signed = await signAccumulateRule(signer, rule, signedAtMs);
  const put = () => putJson(`/v1/documents/accumulate_rules/${encodeURIComponent(rule.id)}`, { readVersion, body: signed });
  try {
    await put();
  } catch (error) {
    if (!(error instanceof ApiRequestError && error.serverCode === "device_key_required")) throw error;
    await bind(signer);
    await put();
  }
}

export async function deleteRule(rule: StoredRule): Promise<void> {
  await sendNoContent("DELETE", `/v1/documents/accumulate_rules/${encodeURIComponent(rule.signed.rule.id)}`, JSON.stringify({ readVersion: rule.version }));
}

export async function fetchLease(fetcher: typeof fetch = fetch): Promise<AccumulateLeaseView | null> {
  const response = await fetcher("/v1/accumulate/lease", { credentials: "include" });
  if (response.status === 404) return null;
  return readJson<AccumulateLeaseView>(response);
}

export async function grantLease(envelope: string, expiresAtMs: number, fetcher: typeof fetch = fetch): Promise<AccumulateLeaseView> {
  return readJson<AccumulateLeaseView>(await fetcher("/v1/accumulate/lease", { method: "PUT", credentials: "include", headers: json, body: JSON.stringify({ envelope, expiresAtMs }) }));
}

export async function endLease(fetcher: typeof fetch = fetch): Promise<void> {
  const response = await fetcher("/v1/accumulate/lease", { method: "DELETE", credentials: "include", headers: json, body: "{}" });
  if (!response.ok) throw await responseError(response);
}

export async function fetchRuns(fetcher: typeof fetch = fetch): Promise<AccumulateRunRecord[]> {
  return readJson<AccumulateRunRecord[]>(await fetcher("/v1/accumulate/runs", { credentials: "include" }));
}

export const leaseExpiry = (nowMs: number, days: number): number => Math.floor((nowMs + days * DAY_MS) / 1000);

export function newRuleId(random: () => number = Math.random): string {
  return `rule-${Math.floor(random() * 36 ** 8).toString(36).padStart(8, "0")}`;
}

const SKIP_TEXT: Record<Extract<AccumulateRunReply, { type: "skipped" }>["reason"], string> = {
  no_lease: "임대 없음",
  no_quote: "시세 없음",
  missed: "실행 시각을 놓침",
  order_switch_off: "주문 꺼짐",
  rule_expired: "규칙 만료",
  bad_rule: "규칙 서명 확인 실패",
  out_of_range: "규칙 범위 밖",
  cells_full: "게이트웨이 자리 없음",
};

export function runText(reply: AccumulateRunReply): string {
  switch (reply.type) {
    case "accepted":
      return reply.duplicate ? `주문 접수(중복) ${reply.orderNo}` : `주문 접수 ${reply.orderNo}`;
    case "skipped":
      return `건너뜀 · ${SKIP_TEXT[reply.reason]}`;
    case "refused":
      return `거절 · ${reply.error.code}`;
  }
}

export function newRuns(previous: readonly AccumulateRunRecord[] | null, next: readonly AccumulateRunRecord[]): AccumulateRunRecord[] {
  if (previous === null) return [];
  const seen = new Set(previous.map((run) => `${run.ruleId}|${run.runDate}`));
  return next.filter((run) => !seen.has(`${run.ruleId}|${run.runDate}`));
}
