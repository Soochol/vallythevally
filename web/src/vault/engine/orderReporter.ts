import type { OrderAuditResult } from "../../api/generated/contract/OrderAuditResult";
import type { OrderLedgerSnapshot } from "../../api/generated/contract/OrderLedgerSnapshot";
import { resultText, type OrderAudit } from "./orderAudit";
import { REPORT_RETRY_FIRST_MS, REPORT_RETRY_MAX_MS } from "./orderBudget";

export const REPORTED_MEMORY_MAX = 2_000;

export type ReportEnd =
  | { readonly kind: "recorded"; readonly result: OrderAuditResult; readonly ledger: OrderLedgerSnapshot }
  | { readonly kind: "conflict"; readonly result: OrderAuditResult | null; readonly ledger: OrderLedgerSnapshot | null }
  | { readonly kind: "gone" };

export interface OrderReporterDeps {
  readonly audit: Pick<OrderAudit, "result">;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
  readonly ended: (key: string, end: ReportEnd) => void;
}

interface Report {
  readonly key: string;
  readonly accountRef: string;
  readonly result: OrderAuditResult;
  readonly text: string;
}

interface Flight {
  readonly report: Report;
  readonly run: Promise<void>;
}

export class OrderReporter {
  private readonly waiting = new Map<string, Report>();
  private readonly flying = new Map<string, Flight>();
  private readonly delivered = new Map<string, string>();
  private retryTimer: unknown = null;
  private retryDelayMs = REPORT_RETRY_FIRST_MS;
  private epoch = 0;

  constructor(private readonly deps: OrderReporterDeps) {}

  report(key: string, accountRef: string, result: OrderAuditResult): void {
    const text = resultText(result);
    if (this.delivered.get(key) === text || this.flying.get(key)?.report.text === text || this.waiting.get(key)?.text === text) return;
    this.waiting.set(key, { key, accountRef, result, text });
    if (!this.flying.has(key)) this.send(key);
  }

  flush(accountRef: string): void {
    for (const [key, report] of this.waiting) if (report.accountRef === accountRef && !this.flying.has(key)) void this.send(key);
  }

  settles(key: string): boolean {
    const report = this.flying.get(key)?.report ?? this.waiting.get(key);
    return report !== undefined && report.result.result !== "unknown" && report.result.result !== "duplicate";
  }

  get pendingKeys(): string[] {
    return [...new Set([...this.flying.keys(), ...this.waiting.keys()])];
  }

  stop(): void {
    if (this.retryTimer !== null) this.deps.clearTimer(this.retryTimer);
    this.retryTimer = null;
  }

  reset(): void {
    this.epoch += 1;
    this.stop();
    this.waiting.clear();
    this.flying.clear();
    this.delivered.clear();
    this.retryDelayMs = REPORT_RETRY_FIRST_MS;
  }

  private remember(key: string, text: string): void {
    this.delivered.delete(key);
    this.delivered.set(key, text);
    if (this.delivered.size > REPORTED_MEMORY_MAX) {
      const oldest = this.delivered.keys().next().value;
      if (oldest !== undefined) this.delivered.delete(oldest);
    }
  }

  private send(key: string): Promise<void> | undefined {
    const report = this.waiting.get(key);
    if (report === undefined) return undefined;
    this.waiting.delete(key);
    const epoch = this.epoch;
    let failed = false;
    const run = (async () => {
      const verdict = await this.deps.audit.result({ idempotencyKey: key, result: report.result });
      if (this.epoch !== epoch) return;
      if (verdict.kind === "retry" || verdict.kind === "resign") {
        failed = true;
        if (!this.waiting.has(key)) this.waiting.set(key, report);
        this.scheduleRetry();
        return;
      }
      if (verdict.kind === "recorded") this.retryDelayMs = REPORT_RETRY_FIRST_MS;
      this.remember(key, report.text);
      const newer = this.waiting.get(key);
      if (newer !== undefined && newer.text === report.text) this.waiting.delete(key);
      this.deps.ended(key, verdict);
    })().finally(() => {
      if (this.epoch !== epoch) return;
      this.flying.delete(key);
      const next = this.waiting.get(key);
      return next !== undefined && !(failed && next === report) ? this.send(key) : undefined;
    });
    this.flying.set(key, { report, run });
    return run;
  }

  private scheduleRetry(): void {
    if (this.retryTimer !== null) return;
    const delay = this.retryDelayMs;
    this.retryDelayMs = Math.min(delay * 2, REPORT_RETRY_MAX_MS);
    this.retryTimer = this.deps.setTimer(() => {
      this.retryTimer = null;
      for (const key of [...this.waiting.keys()]) if (!this.flying.has(key)) this.send(key);
    }, delay);
  }
}
