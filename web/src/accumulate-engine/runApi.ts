import type { AccumulatePlan } from "../api/generated/contract/AccumulatePlan";
import type { AccumulateRunRecord } from "../api/generated/contract/AccumulateRunRecord";
import type { PendingRecordState } from "./persistedState";

export interface ClaimReply {
  readonly ruleId: string;
  readonly runDate: string;
  readonly plan: AccumulatePlan;
  readonly idempotencyKey: string;
}

export type ClaimResult = { readonly kind: "claimed"; readonly reply: ClaimReply } | { readonly kind: "conflict" } | { readonly kind: "retryable_error" };

export type RecordResult =
  | { readonly kind: "recorded"; readonly record: AccumulateRunRecord }
  | { readonly kind: "conflict" }
  | { readonly kind: "rejected" }
  | { readonly kind: "retryable_error" };

export class AccumulateRunApi {
  constructor(
    private readonly origin: string,
    private readonly fetcher: typeof fetch,
  ) {}

  async runs(): Promise<AccumulateRunRecord[] | null> {
    try {
      const response = await this.fetcher(`${this.origin}/v1/accumulate/runs`, { credentials: "include" });
      if (!response.ok) return null;
      const rows = (await response.json()) as AccumulateRunRecord[];
      return Array.isArray(rows) ? rows : null;
    } catch {
      return null;
    }
  }

  async claim(ruleId: string, runDate: string, plan: AccumulatePlan): Promise<ClaimResult> {
    try {
      const response = await this.send("claims", "POST", { ruleId, runDate, plan });
      if (response.status === 409) return { kind: "conflict" };
      if (!response.ok) return { kind: "retryable_error" };
      return { kind: "claimed", reply: (await response.json()) as ClaimReply };
    } catch {
      return { kind: "retryable_error" };
    }
  }

  async release(ruleId: string, runDate: string): Promise<void> {
    try {
      await this.send("claims", "DELETE", { ruleId, runDate });
    } catch {
      return;
    }
  }

  async record({ ruleId, runDate, reply }: PendingRecordState): Promise<RecordResult> {
    try {
      const response = await this.send("runs", "POST", { ruleId, runDate, reply });
      if (response.ok) return { kind: "recorded", record: (await response.json()) as AccumulateRunRecord };
      if (response.status === 409) return { kind: "conflict" };
      if (response.status === 400 || response.status === 404) return { kind: "rejected" };
      return { kind: "retryable_error" };
    } catch {
      return { kind: "retryable_error" };
    }
  }

  private send(path: "claims" | "runs", method: "POST" | "DELETE", body: object): Promise<Response> {
    return this.fetcher(`${this.origin}/v1/accumulate/${path}`, {
      method,
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ origin: "app", ...body }),
    });
  }
}
