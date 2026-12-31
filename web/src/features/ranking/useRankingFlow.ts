import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import type { Ranking } from "../../api/generated/Ranking";
import { fetchRankingFlow } from "../../api/rankings";
import { hasRankingFlow, type RankingFlow, rankingFlowOf } from "./rankingFlow";

const REFRESH_MS = 60_000;

export function useRankingFlow(ranking: Ranking, enabled: boolean): RankingFlow | null {
  const { data } = useQuery({
    queryKey: ["ranking-flow", ranking],
    queryFn: ({ signal }) => fetchRankingFlow(ranking, signal),
    enabled: enabled && hasRankingFlow(ranking),
    staleTime: REFRESH_MS / 2,
    refetchInterval: REFRESH_MS,
  });
  return useMemo(() => rankingFlowOf(data), [data]);
}
