import { useEffect, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { DebouncedSlotLease, LeaseHandle } from "../../stores/quoteLease";
import { quoteBook } from "../../stores/realtime";

const handle = new LeaseHandle(quoteBook, { tier: "heatmap" });
const slots = new DebouncedSlotLease<string>(
  (a, b) => a === b,
  (keys) => handle.update([...new Set([...keys].flatMap((key) => (key === "" ? [] : key.split(","))))]),
);

export function useWhaleQuoteLease(symbols: readonly SymbolCode[]): void {
  const token = useRef(Symbol("whale-quotes")).current;
  const key = [...new Set(symbols)].sort().join(",");
  useEffect(() => slots.register(token, key), [token, key]);
  useEffect(() => () => slots.unregister(token), [token]);
}
