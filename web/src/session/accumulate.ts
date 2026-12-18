import type { AccumulateRule } from "../api/generated/contract/AccumulateRule";
import type { AccumulateRunRecord } from "../api/generated/contract/AccumulateRunRecord";
import type { AccumulateRunReply } from "../api/generated/contract/AccumulateRunReply";
import type { SignedAccumulateRule } from "../api/generated/contract/SignedAccumulateRule";
import type { StoredDocument } from "../api/generated/contract/StoredDocument";
import { ApiRequestError, getJson, putJson, responseError, sendNoContent } from "../api/http";
import { useServerClock } from "../api/serverClock";
import { bindDeviceKey, type DeviceSigner } from "../feed/ticket";
import { signAccumulateRule } from "../orders/signing";

export const RULE_DAY_CHOICES = [30, 90, 180, 365] as const;
export const RUNS_POLL_MS = 60_000;

async function readJson<T>(response: Response): Promise<T> {
  if (!response.ok) throw await responseError(response);
  return (await response.json()) as T;
}

export interface StoredRule {
  readonly version: number;
  readonly signed: SignedAccumulateRule;
}

export async function fetchRules(signal?: AbortSignal): Promise<StoredRule[]> {
  const documents = await getJson<StoredDocument[]>("/v1/documents/accumulate_rules", signal);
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

export async function fetchRuns(fetcher: typeof fetch = fetch, signal?: AbortSignal): Promise<AccumulateRunRecord[]> {
  let response: Response;
  try {
    response = await fetcher("/v1/accumulate/runs", { credentials: "include", signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiRequestError("network", "서버에 연결하지 못했습니다");
  }
  useServerClock.getState().observe(response.headers.get("Date"), performance.now());
  return readJson<AccumulateRunRecord[]>(response);
}

export function newRuleId(random: () => number = Math.random): string {
  return `rule-${Math.floor(random() * 36 ** 8).toString(36).padStart(8, "0")}`;
}

const SKIP_TEXT: Record<Extract<AccumulateRunReply, { type: "skipped" }>["reason"], string> = {
  no_lease: "임대 없음",
  no_quote: "시세 없음",
  missed: "실행 시각을 놓침",
  order_switch_off: "계좌를 쓸 수 없음",
  rule_expired: "규칙 만료",
  bad_rule: "규칙 서명 확인 실패",
  out_of_range: "규칙 범위 밖",
  cells_full: "연결 자리 없음",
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

