import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolDaySummary } from "../../api/generated/SymbolDaySummary";
import { daySummaryQueryKey } from "../../api/userData";
import { useDaySummary } from "../../stores/daySummary";

const KRX_LAST_FRESH_MS = 10_000;

export const krxLastOf = ({ price, previousClose, volume }: SymbolDaySummary): number | null =>
  volume === null ? previousClose : price ?? previousClose;

export function krxLastNow(client: QueryClient, code: SymbolCode): number | null {
  const state = client.getQueryState<SymbolDaySummary>(daySummaryQueryKey(code, "krx"));
  if (state?.data === undefined || Date.now() - state.dataUpdatedAt > KRX_LAST_FRESH_MS) return null;
  return krxLastOf(state.data);
}

export function useKrxLast(code: SymbolCode, watched: boolean): number | null {
  const client = useQueryClient();
  useDaySummary(code, "krx", watched);
  return krxLastNow(client, code);
}
