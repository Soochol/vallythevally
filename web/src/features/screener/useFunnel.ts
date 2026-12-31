import { useQuery } from "@tanstack/react-query";
import type { Screen } from "../../api/generated/Screen";
import type { ScreenerFunnel } from "../../api/generated/ScreenerFunnel";
import { fetchFunnel } from "../../api/screener";
import type { PastDateRange } from "../../lib/screener";
import { screenKey } from "../../stores/screener";
import { clauseNumbers } from "./offConditions";

const REFRESH_MS = 30_000;

interface FunnelOptions {
  readonly screen: Screen | null;
  readonly stamp: string;
  readonly past: Pick<PastDateRange, "from" | "to"> | null;
  readonly ready: boolean;
  readonly refreshing: boolean;
}

export interface FunnelView {
  readonly funnel: ScreenerFunnel | null;
  readonly settling: boolean;
}

export function useFunnel({ screen, stamp, past, ready, refreshing }: FunnelOptions): FunnelView {
  const clauses = screen === null ? 0 : (clauseNumbers(screen).at(-1) ?? -1) + 1;
  const shape = `${screen?.id}:${screen?.conditions.length}:${past === null ? "today" : "past"}`;
  const { data, isPlaceholderData } = useQuery({
    queryKey: ["screener", "funnel", shape, screen && screenKey(screen), stamp, past?.from, past?.to],
    queryFn: ({ signal }) => fetchFunnel({ screen: screen!, past: past && { from: past.from, to: past.to } }, signal),
    enabled: ready && clauses > 1,
    staleTime: past ? Number.POSITIVE_INFINITY : REFRESH_MS / 2,
    refetchInterval: refreshing && past === null ? REFRESH_MS : false,
    placeholderData: (previous, query) => (query?.queryKey[2] === shape ? previous : undefined),
    retry: false,
  });
  return { funnel: clauses > 1 ? data ?? null : null, settling: isPlaceholderData };
}
