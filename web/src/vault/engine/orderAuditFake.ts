import type { OrderDiagnosticRequest } from "../../api/generated/contract/OrderDiagnosticRequest";
import type { OrderAuditOrigin } from "../../api/generated/contract/OrderAuditOrigin";
import type { OrderAuditResult } from "../../api/generated/contract/OrderAuditResult";
import type { OrderAuditResultRequest } from "../../api/generated/contract/OrderAuditResultRequest";
import type { OrderCommand } from "../../api/generated/contract/OrderCommand";
import type { OrderIntentRequest } from "../../api/generated/contract/OrderIntentRequest";
import type { OrderLedgerSnapshot } from "../../api/generated/contract/OrderLedgerSnapshot";
import type { OrderLedgerView } from "../../api/generated/contract/OrderLedgerView";
import { LEDGER_RESULT_KEYS_MAX, resultText, type IntentVerdict, type OrderAudit, type ResultVerdict, type SendStartVerdict } from "./orderAudit";
import { accountRefOfTarget, ORDER_WINDOW_MS, resultUnknown } from "./orderLedger";

interface FakeRow {
  readonly key: string;
  readonly origin: OrderAuditOrigin;
  readonly command: OrderCommand;
  readonly atMs: number;
  readonly confirmHighValue?: boolean;
  result: OrderAuditResult | null;
  settledAtMs?: number;
  lapsed?: boolean;
  sendStartedAtMs?: number;
  unknownReported?: boolean;
}

export type FakeAuditPath = "intent" | "result" | "ledger" | "send_started";

const numbered = (result: OrderAuditResult): boolean => result.result === "accepted" || (result.result === "resolved" && result.orderNo !== undefined && result.by !== "user");

const orderNoOf = (result: OrderAuditResult | null): string | null => (result?.result === "accepted" || result?.result === "resolved" ? result.orderNo ?? null : null);

const sortedJson = (value: unknown): string => {
  const sorted = (item: unknown): unknown =>
    typeof item === "object" && item !== null && !Array.isArray(item) ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, sorted((item as Record<string, unknown>)[key])])) : item;
  return JSON.stringify(sorted(value));
};

export const replacesUnnumbered = (settled: OrderAuditResult, incoming: OrderAuditResult): boolean => settled.result === "resolved" && settled.orderNo === undefined && numbered(incoming);

export class FakeLedgerServer implements OrderAudit {
  version = 0;
  nowMs = 1_000;
  down = false;
  readonly diagnostics: OrderDiagnosticRequest[] = [];
  readonly rows = new Map<string, FakeRow>();
  readonly calls: { readonly path: FakeAuditPath; readonly body?: unknown }[] = [];

  private openPlace(row: FakeRow): boolean {
    return row.result === null && row.command.type === "place" && row.lapsed !== true;
  }

  lapse(): void {
    let expired = false;
    for (const row of this.rows.values()) {
      if (!this.openPlace(row) || row.atMs >= this.nowMs - ORDER_WINDOW_MS) continue;
      row.lapsed = true;
      expired = true;
    }
    if (expired) this.version += 1;
  }

  snapshot(): OrderLedgerSnapshot {
    const open = [...this.rows.values()].filter((row) => this.openPlace(row)).sort((a, b) => a.atMs - b.atMs || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map((row) => ({ origin: row.origin, idempotencyKey: row.key, command: row.command, atMs: row.atMs, sendStarted: row.sendStartedAtMs !== undefined, unknownReported: row.unknownReported === true, ...(row.confirmHighValue === true ? { confirmHighValue: true } : {}) }));
    return { version: this.version, open, claimed: this.claimed() };
  }

  open(key: string, command: OrderCommand, origin: OrderAuditOrigin = "web", confirmHighValue?: boolean): void {
    this.rows.set(key, { key, origin, command, atMs: this.nowMs, result: null, ...(confirmHighValue === true ? { confirmHighValue: true } : {}), ...(origin === "gateway" ? { sendStartedAtMs: this.nowMs } : {}) });
    this.version += 1;
  }

  openUnknown(key: string, command: OrderCommand, origin: OrderAuditOrigin = "web"): void {
    this.open(key, command, origin);
    this.rows.get(key)!.unknownReported = true;
  }

  async sendStarted(key: string): Promise<SendStartVerdict> {
    this.calls.push({ path: "send_started", body: key });
    if (this.down) return "unreachable";
    this.lapse();
    const row = this.rows.get(key);
    if (row === undefined) return "not_found";
    if (row.result !== null || row.lapsed === true || row.atMs < this.nowMs - ORDER_WINDOW_MS) return "closed";
    if (row.sendStartedAtMs === undefined) {
      row.sendStartedAtMs = this.nowMs;
      this.version += 1;
    }
    return "marked";
  }

  async intent(request: OrderIntentRequest): Promise<IntentVerdict> {
    this.calls.push({ path: "intent", body: request });
    if (this.down) return { kind: "unreachable" };
    const { order, origin, confirmHighValue } = request;
    const key = order.idempotencyKey;
    this.lapse();
    for (const [held, row] of this.rows) if ((row.settledAtMs ?? row.atMs) < this.nowMs - ORDER_WINDOW_MS) this.rows.delete(held);
    const prior = this.rows.get(key);
    if (prior !== undefined) {
      if (sortedJson(prior.command) !== sortedJson(order.command)) return { kind: "refused", code: "idempotency_conflict", ledger: this.snapshot() };
      return { kind: "duplicate", ledger: this.snapshot(), result: prior.result };
    }
    const account = accountRefOfTarget(order.command.target);
    const fenced = order.command.type === "place" && [...this.rows.values()].some((row) => this.openPlace(row) && resultUnknown({ atMs: row.atMs, unknownReported: row.unknownReported === true }, this.nowMs) && accountRefOfTarget(row.command.target) === account);
    if (fenced) return { kind: "refused", code: "unknown_pending", ledger: this.snapshot() };
    this.open(key, order.command, origin, confirmHighValue);
    return { kind: "recorded", ledger: this.snapshot() };
  }

  async result(request: OrderAuditResultRequest): Promise<ResultVerdict> {
    this.calls.push({ path: "result", body: request });
    if (this.down) return { kind: "retry" };
    this.lapse();
    const row = this.rows.get(request.idempotencyKey);
    if (row === undefined) return { kind: "gone" };
    const incoming = request.result;
    if (row.result === null) {
      if (incoming.result === "duplicate" || (incoming.result === "unknown" && row.command.type === "place")) {
        if (this.openPlace(row) && row.unknownReported !== true) {
          row.unknownReported = true;
          this.version += 1;
        }
        return { kind: "recorded", result: incoming, ledger: this.snapshot() };
      }
      row.result = incoming;
      row.settledAtMs = this.nowMs;
      this.version += 1;
      return { kind: "recorded", result: incoming, ledger: this.snapshot() };
    }
    if (resultText(row.result) === resultText(incoming)) return { kind: "recorded", result: row.result, ledger: this.snapshot() };
    if (replacesUnnumbered(row.result, incoming)) {
      row.result = incoming;
      row.settledAtMs = this.nowMs;
      this.version += 1;
      return { kind: "recorded", result: incoming, ledger: this.snapshot() };
    }
    return { kind: "conflict", result: row.result, ledger: this.snapshot() };
  }

  claimed(): string[] {
    const since = this.nowMs - ORDER_WINDOW_MS;
    const settled = [...this.rows.values()]
      .filter((row) => row.settledAtMs !== undefined && row.settledAtMs >= since)
      .sort((a, b) => a.settledAtMs! - b.settledAtMs! || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    const claimed: string[] = [];
    for (const row of settled) {
      const orderNo = orderNoOf(row.result);
      if (orderNo !== null && !claimed.includes(orderNo)) claimed.push(orderNo);
    }
    return claimed;
  }

  async ledger(keys: readonly string[] = []): Promise<OrderLedgerView | null> {
    this.calls.push({ path: "ledger", body: keys });
    if (this.down) return null;
    const asked = [...new Set(keys)];
    this.lapse();
    const results = asked.flatMap((key) => {
      const result = this.rows.get(key)?.result;
      return result === null || result === undefined ? [] : [{ idempotencyKey: key, result }];
    });
    return { ...this.snapshot(), results };
  }

  async diagnostic(request: OrderDiagnosticRequest): Promise<boolean> {
    if (this.down) return false;
    this.diagnostics.push(request);
    return true;
  }

  count(path: FakeAuditPath): number {
    return this.calls.filter((call) => call.path === path).length;
  }
}

export type FakeHttpPath = "intent" | "result" | "intents" | "results" | "ledger" | "send-started" | "diagnostic";

export interface FakeHttpAnswer {
  readonly status: number;
  readonly body?: unknown;
}

const refusal = (status: number, code: string, rest: object = {}): FakeHttpAnswer => ({ status, body: { code, message: code, ...rest } });

async function answerBatchHttp(server: FakeLedgerServer, path: "intent" | "result", query: URLSearchParams, requests: readonly unknown[]): Promise<FakeHttpAnswer> {
  const items: object[] = [];
  for (const request of requests) {
    const idempotencyKey = path === "intent" ? (request as OrderIntentRequest).order.idempotencyKey : (request as OrderAuditResultRequest).idempotencyKey;
    const one = await answerLedgerHttp(server, path, query, request);
    if (one.status === 503) return one;
    const { ledger: _ledger, message: _message, ...item } = one.body as Record<string, unknown>;
    items.push({ idempotencyKey, ...item });
  }
  return { status: 200, body: { items, ledger: server.snapshot() } };
}

export async function answerLedgerHttp(server: FakeLedgerServer, path: FakeHttpPath, query: URLSearchParams, body: unknown): Promise<FakeHttpAnswer> {
  switch (path) {
    case "diagnostic":
      return (await server.diagnostic(body as OrderDiagnosticRequest)) ? { status: 204 } : { status: 503 };
    case "ledger": {
      const keys = (query.get("results") ?? "").split(",").filter((key) => key !== "");
      if (new Set(keys).size > LEDGER_RESULT_KEYS_MAX) return refusal(400, "invalid_request");
      const view = await server.ledger(keys);
      return view === null ? { status: 503 } : { status: 200, body: view };
    }
    case "intents":
      return answerBatchHttp(server, "intent", query, body as readonly unknown[]);
    case "results":
      return answerBatchHttp(server, "result", query, body as readonly unknown[]);
    case "intent": {
      const verdict = await server.intent(body as OrderIntentRequest);
      if (verdict.kind === "unreachable") return { status: 503 };
      if (verdict.kind === "refused") return refusal(409, verdict.code, { ledger: verdict.ledger });
      if (verdict.kind === "recorded") return { status: 200, body: { state: "recorded", ledger: verdict.ledger } };
      return { status: 200, body: { state: "duplicate", ledger: verdict.ledger, ...(verdict.result === null ? {} : { result: verdict.result }) } };
    }
    case "result": {
      const verdict = await server.result(body as OrderAuditResultRequest);
      if (verdict.kind === "recorded") return { status: 200, body: { result: verdict.result, ledger: verdict.ledger } };
      if (verdict.kind === "conflict") return refusal(409, "result_conflict", { result: verdict.result, ledger: verdict.ledger });
      return verdict.kind === "gone" ? refusal(404, "order_intent_not_found") : { status: 503 };
    }
    case "send-started": {
      const verdict = await server.sendStarted((body as { idempotencyKey: string }).idempotencyKey);
      if (verdict === "marked") return { status: 204 };
      if (verdict === "closed") return refusal(409, "order_intent_closed");
      return verdict === "not_found" ? refusal(404, "order_intent_not_found") : { status: 503 };
    }
  }
}
