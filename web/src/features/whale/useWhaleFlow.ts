import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { fetchWhaleFlow, fetchWhaleLines } from "../../api/whales";
import type { WhaleMinWon } from "../../layout/windows/whaleThreshold";
import { type WhaleFlow, whaleFlowOf } from "./whaleFlow";
import { type WhaleLines, whaleLinesOf } from "./whaleLine";

const RECENT_REFRESH_MS = 10_000;
const DAY_REFRESH_MS = 60_000;
const LINES_REFRESH_MS = 30_000;
const ASK_DELAY_MS = 120;
const ASKED_MOST = 120;

export interface WhaleFlowRead {
  readonly flow: WhaleFlow | null;
  readonly failed: boolean;
}

export function useWhaleFlow(minWon: WhaleMinWon, recent: boolean, enabled: boolean): WhaleFlowRead {
  const { data, isError } = useQuery({
    queryKey: ["whale-flow", minWon],
    queryFn: ({ signal }) => fetchWhaleFlow(minWon, signal),
    enabled,
    staleTime: RECENT_REFRESH_MS,
    refetchInterval: recent ? RECENT_REFRESH_MS : DAY_REFRESH_MS,
  });
  const flow = useMemo(() => (data === undefined ? null : whaleFlowOf(data)), [data]);
  return { flow, failed: isError && data === undefined };
}

export function useWhaleLines(minWon: WhaleMinWon, symbols: readonly SymbolCode[], enabled: boolean): WhaleLines | null {
  const [asked, setAsked] = useState<readonly SymbolCode[]>([]);
  const wanted = [...symbols].sort().join(",");
  useEffect(() => {
    const codes = wanted === "" ? [] : wanted.split(",");
    if (!enabled || codes.every((code) => asked.includes(code))) return;
    const timer = setTimeout(() => setAsked([...new Set([...codes, ...asked])].slice(0, Math.max(ASKED_MOST, codes.length))), ASK_DELAY_MS);
    return () => clearTimeout(timer);
  }, [wanted, asked, enabled]);
  const { data } = useQuery({
    queryKey: ["whale-lines", minWon, asked],
    queryFn: ({ signal }) => fetchWhaleLines(minWon, asked, signal),
    enabled: enabled && asked.length > 0,
    staleTime: LINES_REFRESH_MS / 2,
    refetchInterval: LINES_REFRESH_MS,
    placeholderData: (previous, query) => (query?.queryKey[1] === minWon ? previous : undefined),
  });
  return useMemo(() => (data === undefined ? null : whaleLinesOf(data)), [data]);
}
