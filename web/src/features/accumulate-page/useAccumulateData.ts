import { useEffect, useMemo } from "react";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createAccumulateRule,
  deleteAccumulateRule,
  dryRunAccumulateRule,
  fetchAccumulateOverview,
  fetchAccumulateRuns,
  setAccumulateRuleMode,
  updateAccumulateRule,
  updateAccumulateSettings,
} from "../../api/accumulate";
import type { AccumulateOutcome } from "../../api/generated/AccumulateOutcome";
import type { AccumulateRuleInput } from "../../api/generated/AccumulateRuleInput";
import type { AccumulateRuleModeInput } from "../../api/generated/AccumulateRuleModeInput";
import type { AccumulateSettingsInput } from "../../api/generated/AccumulateSettingsInput";
import { fetchQuotes } from "../../api/userData";
import { usePublicMode } from "../../public-mode/serverMode";
import { marketSocket } from "../../stores/realtime";

const RUNS_PAGE_SIZE = 50;
const QUOTES_STALE_MS = 30_000;

export const ACCUMULATE_QUERY_KEY = ["accumulate"] as const;

export function useAccumulateRealtimeSync(enabled: boolean) {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    return marketSocket.watchAccumulate(() => {
      void queryClient.invalidateQueries({ queryKey: ACCUMULATE_QUERY_KEY });
    });
  }, [enabled, queryClient]);
}

export function useAccumulateOverview(enabled: boolean) {
  return useQuery({
    queryKey: [...ACCUMULATE_QUERY_KEY, "overview"],
    queryFn: ({ signal }) => fetchAccumulateOverview(signal),
    enabled,
  });
}

export function useAccumulateRuns(
  filters: { outcome: "all" | AccumulateOutcome; ruleId: string },
  enabled: boolean,
) {
  return useInfiniteQuery({
    queryKey: [...ACCUMULATE_QUERY_KEY, "runs", filters.outcome, filters.ruleId],
    queryFn: ({ pageParam, signal }) =>
      fetchAccumulateRuns(
        {
          outcome: filters.outcome === "all" ? undefined : filters.outcome,
          rule: filters.ruleId === "all" ? undefined : filters.ruleId,
          before: pageParam,
          limit: RUNS_PAGE_SIZE,
        },
        signal,
      ),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (lastPage) => lastPage.nextBeforeId ?? undefined,
    enabled,
  });
}

export function useAccumulateQuotes(codes: readonly string[], enabled: boolean): ReadonlyMap<string, number> {
  const publicMode = usePublicMode();
  const uniqueCodes = useMemo(() => [...new Set(codes)].sort(), [codes]);
  const query = useQuery({
    queryKey: [...ACCUMULATE_QUERY_KEY, "quotes", uniqueCodes],
    queryFn: ({ signal }) => fetchQuotes(uniqueCodes, "krx", signal),
    enabled: enabled && !publicMode && uniqueCodes.length > 0,
    staleTime: QUOTES_STALE_MS,
    retry: false,
  });
  return useMemo(() => {
    const map = new Map<string, number>();
    for (const quote of query.data ?? []) {
      if (quote.price > 0) map.set(quote.symbol, quote.price);
    }
    return map;
  }, [query.data]);
}

export function useAccumulateMutations() {
  const queryClient = useQueryClient();
  const invalidate = () => queryClient.invalidateQueries({ queryKey: ACCUMULATE_QUERY_KEY });

  const createRule = useMutation({
    mutationFn: (input: AccumulateRuleInput) => createAccumulateRule(input),
    onSuccess: invalidate,
  });

  const updateRule = useMutation({
    mutationFn: ({ id, input }: { id: string; input: AccumulateRuleInput }) => updateAccumulateRule(id, input),
    onSuccess: invalidate,
  });

  const deleteRule = useMutation({
    mutationFn: (id: string) => deleteAccumulateRule(id),
    onSuccess: invalidate,
  });

  const setMode = useMutation({
    mutationFn: ({ id, input }: { id: string; input: AccumulateRuleModeInput }) => setAccumulateRuleMode(id, input),
    onSuccess: invalidate,
  });

  const dryRun = useMutation({
    mutationFn: (id: string) => dryRunAccumulateRule(id),
    onSuccess: invalidate,
  });

  const updateSettings = useMutation({
    mutationFn: (input: AccumulateSettingsInput) => updateAccumulateSettings(input),
    onSuccess: invalidate,
  });

  return { createRule, updateRule, deleteRule, setMode, dryRun, updateSettings };
}
