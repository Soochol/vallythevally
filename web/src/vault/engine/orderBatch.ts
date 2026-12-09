import type { OrderAuditResultRequest } from "../../api/generated/contract/OrderAuditResultRequest";
import type { OrderDiagnosticRequest } from "../../api/generated/contract/OrderDiagnosticRequest";
import type { OrderIntentRequest } from "../../api/generated/contract/OrderIntentRequest";
import type { OrderLedgerView } from "../../api/generated/contract/OrderLedgerView";
import { HttpOrderAudit, type BatchOrderAudit, type HttpAuditDeps, type IntentVerdict, type OrderAudit, type ResultVerdict, type SendStartVerdict } from "./orderAudit";

export const ORDER_BATCH_MAX = 20;
export const INTENT_GATHER_MS = 0;
export const RESULT_GATHER_MS = 25;

export type GatherTimers = Pick<HttpAuditDeps, "setTimer" | "clearTimer">;

interface Held<TRequest, TVerdict> {
  readonly request: TRequest;
  readonly answer: (verdict: TVerdict) => void;
  readonly refuse: (error: unknown) => void;
}

class Gathering<TRequest, TVerdict> {
  private readonly held: Held<TRequest, TVerdict>[] = [];
  private timer: unknown = null;

  constructor(
    private readonly timers: GatherTimers,
    private readonly waitMs: number,
    private readonly one: (request: TRequest) => Promise<TVerdict>,
    private readonly many: (requests: readonly TRequest[]) => Promise<readonly TVerdict[]>,
    private readonly lost: TVerdict,
    private readonly ahead: () => void = () => undefined,
  ) {}

  add(request: TRequest): Promise<TVerdict> {
    return new Promise((answer, refuse) => {
      this.held.push({ request, answer, refuse });
      if (this.held.length >= ORDER_BATCH_MAX) this.send();
      else this.timer ??= this.timers.setTimer(() => this.send(), this.waitMs);
    });
  }

  send(): void {
    if (this.timer !== null) this.timers.clearTimer(this.timer);
    this.timer = null;
    const batch = this.held.splice(0);
    if (batch.length === 0) return;
    this.ahead();
    const verdicts = batch.length === 1 ? this.one(batch[0]!.request).then((verdict) => [verdict]) : this.many(batch.map((held) => held.request));
    void verdicts.then(
      (got) => batch.forEach((held, index) => held.answer(got[index] ?? this.lost)),
      (error: unknown) => batch.forEach((held) => held.refuse(error)),
    );
  }
}

const signedByUser = ({ result, resolution }: OrderAuditResultRequest): boolean => resolution !== undefined || (result.result === "resolved" && result.by === "user");

export class BatchedOrderAudit implements OrderAudit {
  private readonly intending: Gathering<OrderIntentRequest, IntentVerdict>;
  private readonly reporting: Gathering<OrderAuditResultRequest, ResultVerdict>;

  constructor(
    private readonly inner: BatchOrderAudit,
    timers: GatherTimers,
  ) {
    this.reporting = new Gathering<OrderAuditResultRequest, ResultVerdict>(timers, RESULT_GATHER_MS, (request) => inner.result(request), (requests) => inner.results(requests), { kind: "retry" });
    this.intending = new Gathering<OrderIntentRequest, IntentVerdict>(timers, INTENT_GATHER_MS, (request) => inner.intent(request), (requests) => inner.intents(requests), { kind: "unreachable" }, () => this.reporting.send());
  }

  intent(request: OrderIntentRequest): Promise<IntentVerdict> {
    return this.intending.add(request);
  }

  result(request: OrderAuditResultRequest): Promise<ResultVerdict> {
    return signedByUser(request) ? this.inner.result(request) : this.reporting.add(request);
  }

  sendStarted(key: string): Promise<SendStartVerdict> {
    return this.inner.sendStarted(key);
  }

  ledger(keys?: readonly string[]): Promise<OrderLedgerView | null> {
    return this.inner.ledger(keys);
  }

  diagnostic(request: OrderDiagnosticRequest): Promise<boolean> {
    return this.inner.diagnostic(request);
  }
}

export function workerOrderAudit(deps: HttpAuditDeps): OrderAudit {
  return new BatchedOrderAudit(new HttpOrderAudit(deps), deps);
}
