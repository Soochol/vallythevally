import type { ExecutionForensics } from "../api/generated/ExecutionForensics";
import type { SymbolKind } from "../api/generated/SymbolKind";

export interface ForensicsFillInput {
  readonly orderNo: string;
  readonly code: string;
  readonly name: string;
  readonly side: "buy" | "sell";
  readonly quantity: number;
  readonly price: number;
  readonly time: string;
}

export interface ForensicsBarInput {
  readonly t: number;
  readonly open: number;
  readonly high: number;
  readonly low: number;
  readonly close: number;
  readonly volume: number;
}

export interface ForensicsProgramRowInput {
  readonly recvMs: number;
  readonly secs: number;
  readonly netBuyAmountMillionWon: number;
  readonly netBuyAmountChangeMillionWon: number;
}

export interface ForensicsMicroEventInput {
  readonly recvMs: number;
  readonly kind: "spoof_cancel" | "iceberg_absorb";
  readonly side: "bid" | "ask";
  readonly ratioBps: number;
}

export interface ForensicsSymbolSeriesInput {
  readonly kind?: SymbolKind;
  readonly bars: readonly ForensicsBarInput[];
  readonly program: readonly ForensicsProgramRowInput[];
  readonly microEvents: readonly ForensicsMicroEventInput[];
}

export interface ForensicsDayInput {
  readonly date: string;
  readonly account: string | null;
  readonly fills: readonly ForensicsFillInput[];
  readonly symbols: Readonly<Record<string, ForensicsSymbolSeriesInput>>;
}

export type ToForensicsWorker = {
  readonly type: "compute";
  readonly id: number;
  readonly inputJson: string;
};

export type FromForensicsWorker =
  | { readonly type: "done"; readonly id: number; readonly result: ExecutionForensics }
  | { readonly type: "error"; readonly id: number; readonly message: string }
  | { readonly type: "fatal"; readonly message: string };
