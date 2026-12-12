import type { TradingExecutionHistory } from "./generated/TradingExecutionHistory";

export type PastCoverage = { readonly kind: "full" } | { readonly kind: "cut"; readonly before: string };

export interface ExecutionHistory {
  readonly history: TradingExecutionHistory;
  readonly past: PastCoverage;
}

export type BrokerPast = { readonly kind: "full" } | { readonly kind: "served_from" | "refused_day"; readonly day: string };

export interface BrokerExecutionHistory {
  readonly history: TradingExecutionHistory;
  readonly past: BrokerPast;
}
