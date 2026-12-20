import type { GatewayErrorCode } from "../../api/generated/contract/GatewayErrorCode";
import type { OrderAuditResult } from "../../api/generated/contract/OrderAuditResult";
import type { OrderDiagnosticRequest } from "../../api/generated/contract/OrderDiagnosticRequest";
import type { OrderAuditResultRequest } from "../../api/generated/contract/OrderAuditResultRequest";
import type { OrderIntentBatchItem } from "../../api/generated/contract/OrderIntentBatchItem";
import type { OrderIntentOpen } from "../../api/generated/contract/OrderIntentOpen";
import type { OrderIntentRequest } from "../../api/generated/contract/OrderIntentRequest";
import type { OrderLedgerSnapshot } from "../../api/generated/contract/OrderLedgerSnapshot";
import type { OrderLedgerView } from "../../api/generated/contract/OrderLedgerView";
import type { OrderResultBatchItem } from "../../api/generated/contract/OrderResultBatchItem";
import type { OrderSendStartRequest } from "../../api/generated/contract/OrderSendStartRequest";
import type { SignedOrderResolution } from "../../api/generated/contract/SignedOrderResolution";
import { parseOrderCommand } from "../protocol";
import { onThisClock } from "./orderLedger";
import { INTENT_TIMEOUT_MS, LEDGER_TIMEOUT_MS, MARK_TIMEOUT_MS, RESOLVE_TIMEOUT_MS } from "./orderBudget";

export const LEDGER_RESULT_KEYS_MAX = 32;

export type IntentVerdict =
  | { readonly kind: "recorded"; readonly ledger: OrderLedgerSnapshot }
  | { readonly kind: "duplicate"; readonly ledger: OrderLedgerSnapshot; readonly result: OrderAuditResult | null }
  | { readonly kind: "refused"; readonly code: GatewayErrorCode; readonly ledger: OrderLedgerSnapshot | null }
  | { readonly kind: "unreachable" };

export type ResignCode = "stale_signature" | "bad_signature" | "device_key_required";

export type ResultVerdict =
  | { readonly kind: "recorded"; readonly result: OrderAuditResult; readonly ledger: OrderLedgerSnapshot }
  | { readonly kind: "conflict"; readonly result: OrderAuditResult | null; readonly ledger: OrderLedgerSnapshot | null }
  | { readonly kind: "gone" }
  | { readonly kind: "resign"; readonly code: ResignCode }
  | { readonly kind: "retry" };

export type SendStartVerdict = "marked" | "closed" | "not_found" | "unreachable";

export interface OrderAudit {
  intent(request: OrderIntentRequest): Promise<IntentVerdict>;
  sendStarted(key: string): Promise<SendStartVerdict>;
  result(request: OrderAuditResultRequest): Promise<ResultVerdict>;
  ledger(keys?: readonly string[]): Promise<OrderLedgerView | null>;
  diagnostic(request: OrderDiagnosticRequest): Promise<boolean>;
}

export interface BatchOrderAudit extends OrderAudit {
  intents(requests: readonly OrderIntentRequest[]): Promise<readonly IntentVerdict[]>;
  results(requests: readonly OrderAuditResultRequest[]): Promise<readonly ResultVerdict[]>;
}

export interface HttpAuditDeps {
  readonly baseUrl: string;
  readonly fetch: (input: string, init?: RequestInit) => Promise<Pick<Response, "status" | "text">>;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly now?: () => number;
}

interface Answer {
  readonly status: number;
  readonly body: unknown;
}

const UNREACHABLE: Answer = { status: 0, body: null };

const INTENT_REFUSALS: Readonly<Record<string, GatewayErrorCode>> = {
  unknown_pending: "unknown_pending",
  idempotency_conflict: "idempotency_conflict",
  bad_signature: "bad_signature",
  stale_signature: "stale_signature",
  device_key_required: "bad_signature",
};

const RESIGN_CODES: readonly ResignCode[] = ["stale_signature", "bad_signature", "device_key_required"];

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const isVersion = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

const isOpenRow = (value: unknown): value is OrderIntentOpen =>
  isRecord(value) &&
  (value.origin === "web" || value.origin === "app" || value.origin === "gateway") &&
  typeof value.idempotencyKey === "string" &&
  parseOrderCommand(value.command) !== null &&
  Number.isSafeInteger(value.atMs) &&
  typeof value.sendStarted === "boolean" &&
  (value.confirmHighValue === undefined || typeof value.confirmHighValue === "boolean");

const RESOLVERS: ReadonlySet<unknown> = new Set(["probe", "fill_notice", "user"]);

export const isAuditResult = (value: unknown): value is OrderAuditResult => {
  if (!isRecord(value)) return false;
  switch (value.result) {
    case "duplicate":
    case "unknown":
      return true;
    case "accepted":
      return typeof value.orderNo === "string";
    case "refused":
      return typeof value.code === "string";
    case "resolved":
      return RESOLVERS.has(value.by) && (value.orderNo === undefined || typeof value.orderNo === "string");
    default:
      return false;
  }
};

export const isLedgerSnapshot = (value: unknown): value is OrderLedgerSnapshot =>
  isRecord(value) && isVersion(value.version) && Array.isArray(value.open) && value.open.every(isOpenRow) && Array.isArray(value.claimed) && value.claimed.every((orderNo) => typeof orderNo === "string");

export const isLedgerView = (value: unknown): value is OrderLedgerView =>
  isLedgerSnapshot(value) &&
  Array.isArray((value as Record<string, unknown>).results) &&
  ((value as Record<string, unknown>).results as unknown[]).every((row) => isRecord(row) && typeof row.idempotencyKey === "string" && isAuditResult(row.result));

const codeOf = (body: unknown): string | null => (isRecord(body) && typeof body.code === "string" ? body.code : null);

const ledgerOf = (body: unknown): OrderLedgerSnapshot | null => (isRecord(body) && isLedgerSnapshot(body.ledger) ? body.ledger : null);

const resultOf = (body: unknown): OrderAuditResult | null => (isRecord(body) && isAuditResult(body.result) ? body.result : null);

export const resultText = (result: OrderAuditResult): string => {
  const sorted = (value: unknown): unknown => (isRecord(value) ? Object.fromEntries(Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => [key, sorted(value[key])])) : value);
  return JSON.stringify(sorted(result));
};

export function intentVerdictOf({ status, body }: Answer): IntentVerdict {
  const ledger = ledgerOf(body);
  if (status === 200 && isRecord(body) && ledger !== null) {
    if (body.state === "recorded") return { kind: "recorded", ledger };
    if (body.state === "duplicate") return { kind: "duplicate", ledger, result: resultOf(body) };
  }
  const refusal = codeOf(body);
  const code = refusal === null ? undefined : INTENT_REFUSALS[refusal];
  return code === undefined ? { kind: "unreachable" } : { kind: "refused", code, ledger };
}

export function resultVerdictOf({ status, body }: Answer): ResultVerdict {
  const ledger = ledgerOf(body);
  const result = resultOf(body);
  if (status === 200 && result !== null && ledger !== null) return { kind: "recorded", result, ledger };
  const code = codeOf(body);
  if (status === 404 && code === "order_intent_not_found") return { kind: "gone" };
  if (status === 409 && code === "result_conflict") return { kind: "conflict", result, ledger };
  const resign = RESIGN_CODES.find((candidate) => candidate === code);
  return resign === undefined ? { kind: "retry" } : { kind: "resign", code: resign };
}

export function sendStartVerdictOf({ status, body }: Answer): SendStartVerdict {
  if (status === 204) return "marked";
  const code = codeOf(body);
  if (status === 409 && code === "order_intent_closed") return "closed";
  if (status === 404 && code === "order_intent_not_found") return "not_found";
  return "unreachable";
}

export class BatchAnswerMismatch extends Error {
  constructor(
    readonly asked: number,
    readonly answered: number,
  ) {
    super(`묶음 답의 항목 수가 다릅니다: 보낸 ${asked}건, 받은 ${answered}건`);
  }
}

function batchItemsOf({ status, body }: Answer, asked: number): readonly unknown[] | null {
  if (status !== 200 || !isRecord(body) || !Array.isArray(body.items)) return null;
  if (body.items.length !== asked) throw new BatchAnswerMismatch(asked, body.items.length);
  return body.items;
}

function intentItemOf(raw: unknown, key: string): OrderIntentBatchItem | null {
  if (!isRecord(raw) || raw.idempotencyKey !== key) return null;
  if (typeof raw.code === "string") return { idempotencyKey: key, code: raw.code };
  if (raw.state !== "recorded" && raw.state !== "duplicate") return null;
  return isAuditResult(raw.result) ? { idempotencyKey: key, state: raw.state, result: raw.result } : { idempotencyKey: key, state: raw.state };
}

function resultItemOf(raw: unknown, key: string): OrderResultBatchItem | null {
  if (!isRecord(raw) || raw.idempotencyKey !== key) return null;
  const result = isAuditResult(raw.result) ? raw.result : undefined;
  if (typeof raw.code === "string") return result === undefined ? { idempotencyKey: key, code: raw.code } : { idempotencyKey: key, code: raw.code, result };
  return result === undefined ? null : { idempotencyKey: key, result };
}

function intentBatchVerdictOf(item: OrderIntentBatchItem | null, ledger: OrderLedgerSnapshot | null): IntentVerdict {
  if (item === null) return { kind: "unreachable" };
  if ("code" in item) {
    const code = INTENT_REFUSALS[item.code];
    return code === undefined ? { kind: "unreachable" } : { kind: "refused", code, ledger };
  }
  if (ledger === null) return { kind: "unreachable" };
  return item.state === "recorded" ? { kind: "recorded", ledger } : { kind: "duplicate", ledger, result: item.result ?? null };
}

function resultBatchVerdictOf(item: OrderResultBatchItem | null, ledger: OrderLedgerSnapshot | null): ResultVerdict {
  if (item === null) return { kind: "retry" };
  if (!("code" in item)) return ledger === null ? { kind: "retry" } : { kind: "recorded", result: item.result, ledger };
  if (item.code === "order_intent_not_found") return { kind: "gone" };
  if (item.code === "result_conflict") return { kind: "conflict", result: item.result ?? null, ledger };
  const resign = RESIGN_CODES.find((candidate) => candidate === item.code);
  return resign === undefined ? { kind: "retry" } : { kind: "resign", code: resign };
}

export const LEDGER_PART_ATTEMPTS = 3;

export const ledgerPath = (keys: readonly string[] = []): string => {
  const asked = [...new Set(keys)];
  return asked.length === 0 ? "/v1/orders/ledger" : `/v1/orders/ledger?results=${asked.map(encodeURIComponent).join(",")}`;
};

export class HttpOrderAudit implements BatchOrderAudit {
  private readonly base: string;

  constructor(private readonly deps: HttpAuditDeps) {
    this.base = deps.baseUrl.replace(/\/+$/, "");
  }

  private async call(method: "GET" | "POST", path: string, timeoutMs: number, body?: unknown): Promise<Answer> {
    const controller = new AbortController();
    const timer = this.deps.setTimer(() => controller.abort(), timeoutMs);
    try {
      const init: RequestInit = {
        method,
        credentials: "include",
        signal: controller.signal,
        ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      };
      const response = await this.deps.fetch(`${this.base}${path}`, init);
      const text = await response.text();
      try {
        return { status: response.status, body: text === "" ? null : (JSON.parse(text) as unknown) };
      } catch {
        return { status: response.status, body: null };
      }
    } catch {
      return UNREACHABLE;
    } finally {
      this.deps.clearTimer(timer);
    }
  }

  private timed({ status, body }: Answer): Answer {
    const receivedMs = (this.deps.now ?? Date.now)();
    if (isLedgerSnapshot(body)) return { status, body: onThisClock(body, receivedMs) };
    if (isRecord(body) && isLedgerSnapshot(body.ledger)) return { status, body: { ...body, ledger: onThisClock(body.ledger, receivedMs) } };
    return { status, body };
  }

  async intent(request: OrderIntentRequest): Promise<IntentVerdict> {
    return intentVerdictOf(this.timed(await this.call("POST", "/v1/orders/intent?ledger=1", INTENT_TIMEOUT_MS, request)));
  }

  async intents(requests: readonly OrderIntentRequest[]): Promise<readonly IntentVerdict[]> {
    const answer = this.timed(await this.call("POST", "/v1/orders/intents?ledger=1", INTENT_TIMEOUT_MS, requests));
    const items = batchItemsOf(answer, requests.length);
    if (items === null) return requests.map(() => intentVerdictOf(answer));
    const ledger = ledgerOf(answer.body);
    return requests.map((request, index) => intentBatchVerdictOf(intentItemOf(items[index], request.order.idempotencyKey), ledger));
  }

  async results(requests: readonly OrderAuditResultRequest[]): Promise<readonly ResultVerdict[]> {
    const answer = this.timed(await this.call("POST", "/v1/orders/results?ledger=1", RESOLVE_TIMEOUT_MS, requests));
    const items = batchItemsOf(answer, requests.length);
    if (items === null) return requests.map(() => resultVerdictOf(answer));
    const ledger = ledgerOf(answer.body);
    return requests.map((request, index) => resultBatchVerdictOf(resultItemOf(items[index], request.idempotencyKey), ledger));
  }

  async sendStarted(key: string): Promise<SendStartVerdict> {
    const request: OrderSendStartRequest = { idempotencyKey: key };
    return sendStartVerdictOf(await this.call("POST", "/v1/orders/send-started", MARK_TIMEOUT_MS, request));
  }

  async result(request: OrderAuditResultRequest): Promise<ResultVerdict> {
    return resultVerdictOf(this.timed(await this.call("POST", "/v1/orders/result?ledger=1", RESOLVE_TIMEOUT_MS, request)));
  }

  async ledger(keys: readonly string[] = []): Promise<OrderLedgerView | null> {
    const asked = [...new Set(keys)];
    if (asked.length <= LEDGER_RESULT_KEYS_MAX) return this.ledgerPart(asked);
    const parts: string[][] = [];
    for (let start = 0; start < asked.length; start += LEDGER_RESULT_KEYS_MAX) parts.push(asked.slice(start, start + LEDGER_RESULT_KEYS_MAX));
    for (let attempt = 0; attempt < LEDGER_PART_ATTEMPTS; attempt += 1) {
      const views = (await Promise.all(parts.map((part) => this.ledgerPart(part)))).filter((view): view is OrderLedgerView => view !== null);
      if (views.length < parts.length) return null;
      if (new Set(views.map((view) => view.version)).size === 1) return views.reduce((merged, view) => ({ ...merged, results: [...merged.results, ...view.results] }));
    }
    return null;
  }

  private async ledgerPart(keys: readonly string[]): Promise<OrderLedgerView | null> {
    const { status, body } = this.timed(await this.call("GET", ledgerPath(keys), LEDGER_TIMEOUT_MS));
    return status === 200 && isLedgerView(body) ? body : null;
  }

  async diagnostic(request: OrderDiagnosticRequest): Promise<boolean> {
    const { status } = await this.call("POST", "/v1/orders/diagnostic", RESOLVE_TIMEOUT_MS, request);
    return status > 0 && status < 500 && status !== 429;
  }
}

export type ConfirmOutcome =
  | { readonly kind: "recorded"; readonly result: OrderAuditResult; readonly ledger: OrderLedgerSnapshot }
  | { readonly kind: "conflict"; readonly result: OrderAuditResult | null; readonly ledger: OrderLedgerSnapshot | null }
  | { readonly kind: "gone" }
  | { readonly kind: "failed" };

export interface ConfirmDeps {
  readonly audit: Pick<OrderAudit, "result">;
  readonly sign: () => Promise<SignedOrderResolution | null>;
  readonly bind?: () => Promise<boolean>;
}

export const userResolutionResult = (resolution: SignedOrderResolution): OrderAuditResult =>
  resolution.orderNo === undefined ? { result: "resolved", by: "user" } : { result: "resolved", orderNo: resolution.orderNo, by: "user" };

export async function confirmByUser(deps: ConfirmDeps): Promise<ConfirmOutcome> {
  let resigned = false;
  let bound = false;
  for (;;) {
    const resolution = await deps.sign();
    if (resolution === null) return { kind: "failed" };
    const verdict = await deps.audit.result({ idempotencyKey: resolution.idempotencyKey, result: userResolutionResult(resolution), resolution });
    switch (verdict.kind) {
      case "recorded":
      case "conflict":
      case "gone":
        return verdict;
      case "retry":
        return { kind: "failed" };
      case "resign":
        if (verdict.code === "device_key_required" && deps.bind !== undefined && !bound) {
          bound = true;
          if (!(await deps.bind())) return { kind: "failed" };
          continue;
        }
        if (verdict.code === "stale_signature" && !resigned) {
          resigned = true;
          continue;
        }
        return { kind: "failed" };
    }
  }
}
