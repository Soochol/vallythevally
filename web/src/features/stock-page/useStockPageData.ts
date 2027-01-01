import { keepPreviousData, useQueries, useQuery } from "@tanstack/react-query";
import { fetchBarsPage } from "../../api/bars";
import { fetchForeignHoldings } from "../../api/foreignHoldings";
import type { Fundamentals } from "../../api/generated/Fundamentals";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { getJson } from "../../api/http";
import { fetchInvestorDays, fetchInvestorNetShares } from "../../api/investors";
import { serverNow, useServerClock } from "../../api/serverClock";
import { kstIsoDate } from "../../lib/kst";
import { shiftCalendarMonths } from "../../lib/kstDate";
import { heatmapBoardQuery } from "../../session/heatmapBoard";
import { useIsVisitor } from "../../stores/persist";
import { useVenue } from "../../stores/ui";
import type { InvestorNet } from "./marketModel";
import { type DayClose, dayCloses, themePeers, type ThemePeers } from "./stockPageModel";

const STALE_MS = 60_000;
const LONGEST_PAGE = 1_000;
const YEAR_PAGE = 280;
const FIVE_YEAR_PAGES = 2;
const INVESTOR_MONTHS = 12;

export type StockVenue = "combined" | "krx";
export type CloseSpan = "year" | "five-years";

function closesQuery(symbol: SymbolCode, venue: StockVenue | null, span: CloseSpan) {
  return {
    queryKey: ["stock-page", "closes", symbol, venue, span],
    queryFn: async ({ signal }: { readonly signal: AbortSignal }): Promise<readonly DayClose[]> => {
      const limit = span === "year" ? YEAR_PAGE : LONGEST_PAGE;
      const latest = await fetchBarsPage({ symbol, venue, period: "D", limit }, signal);
      let bars = latest.current === null ? latest.bars : [...latest.bars, latest.current];
      let before = latest.nextBefore;
      for (let page = 1; span === "five-years" && page < FIVE_YEAR_PAGES && before !== null; page += 1) {
        const older = await fetchBarsPage({ symbol, venue, period: "D", limit, before }, signal);
        bars = [...older.bars, ...bars];
        before = older.nextBefore;
      }
      return dayCloses(bars);
    },
    staleTime: STALE_MS,
  };
}

export const useFiveYearCloses = (code: SymbolCode, venue: StockVenue, enabled = true) => useQuery({ ...closesQuery(code, venue, "five-years"), enabled });

export const useIndexCloses = (symbol: SymbolCode, span: CloseSpan) => useQuery({ ...closesQuery(symbol, null, span), placeholderData: keepPreviousData });

export function useMemberCloses(peers: ThemePeers | null, span: CloseSpan) {
  const answers = useQueries({ queries: (peers?.members ?? []).map(({ symbol }) => closesQuery(symbol, "krx", span)) });
  const isReady = answers.length > 0 && answers.every(({ isPending }) => !isPending);
  return isReady ? answers.map(({ data }) => data ?? []) : null;
}

export interface InvestorYear {
  readonly unit: "amount" | "shares";
  readonly days: readonly InvestorNet[];
}

function useYearSpan() {
  const origin = useServerClock((state) => state.serverTimeOrigin);
  const today = kstIsoDate(Math.floor(serverNow(origin) / 1000));
  return { today, from: shiftCalendarMonths(today, -INVESTOR_MONTHS) };
}

export function useInvestorYear(code: SymbolCode) {
  const visitor = useIsVisitor();
  const { today, from } = useYearSpan();
  return useQuery({
    queryKey: ["stock-page", "investors", code, today, visitor],
    queryFn: async ({ signal }): Promise<InvestorYear> => {
      const { days } = visitor ? await fetchInvestorNetShares(code, from, today, signal) : await fetchInvestorDays(code, from, today, "amount", signal);
      return { unit: visitor ? "shares" : "amount", days };
    },
    staleTime: STALE_MS,
  });
}
export function useForeignWeights(code: SymbolCode) {
  const visitor = useIsVisitor();
  const { today, from } = useYearSpan();
  return useQuery({
    queryKey: ["stock-page", "foreign-weights", code, today],
    queryFn: async ({ signal }) => (await fetchForeignHoldings(code, from, today, signal)).days.toSorted((a, b) => a.day.localeCompare(b.day)),
    staleTime: STALE_MS,
    enabled: !visitor,
  });
}

export function useThemePeers(code: SymbolCode): ThemePeers | null {
  const visitor = useIsVisitor();
  const venue = useVenue();
  const board = useQuery({ ...heatmapBoardQuery(venue, "rate"), refetchInterval: false, enabled: !visitor });
  return board.data === undefined ? null : themePeers(board.data.themes, code);
}

export interface PeerFacts {
  readonly code: SymbolCode;
  readonly name: string;
  readonly facts: Fundamentals;
}

export function usePeerFacts(peers: ThemePeers | null, enabled: boolean) {
  return useQuery({
    queryKey: ["stock-page", "peer-facts", peers?.members.map(({ symbol }) => symbol)],
    queryFn: ({ signal }): Promise<readonly PeerFacts[]> => Promise.all(peers!.members.map(async ({ symbol, name }) => ({
      code: symbol,
      name,
      facts: await getJson<Fundamentals>(`/api/symbols/${encodeURIComponent(symbol)}/fundamentals`, signal),
    }))),
    staleTime: STALE_MS,
    enabled: enabled && peers !== null,
  });
}
