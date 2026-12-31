import { useQuery } from "@tanstack/react-query";
import { fetchBarsPage } from "../../api/bars";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { fetchInvestorDays, fetchInvestorNetShares } from "../../api/investors";
import { serverNow, useServerClock } from "../../api/serverClock";
import { kstIsoDate } from "../../lib/kst";
import { shiftDays } from "../../lib/kstDate";
import { heatmapBoardQuery } from "../../session/heatmapBoard";
import { useIsVisitor } from "../../stores/persist";
import { useVenue } from "../../stores/ui";
import { cumulativeNet, dayCloses, type InvestorNet, PEER_DAYS, type PeerRate, rateOverDays, themePeers, type ThemePeers } from "./stockPageModel";

const STALE_MS = 60_000;
const LONGEST_PAGE = 1_000;
const FIVE_YEAR_PAGES = 2;
const INVESTOR_SPAN_DAYS = 90;
const PEERS_AT_ONCE = 4;

export type StockVenue = "combined" | "krx";

export function useFiveYearCloses(code: SymbolCode, venue: StockVenue, enabled: boolean) {
  return useQuery({
    queryKey: ["stock-page", "closes", code, venue],
    queryFn: async ({ signal }) => {
      const latest = await fetchBarsPage({ symbol: code, venue, period: "D", limit: LONGEST_PAGE }, signal);
      let bars = latest.current === null ? latest.bars : [...latest.bars, latest.current];
      let before = latest.nextBefore;
      for (let page = 1; page < FIVE_YEAR_PAGES && before !== null; page += 1) {
        const older = await fetchBarsPage({ symbol: code, venue, period: "D", limit: LONGEST_PAGE, before }, signal);
        bars = [...older.bars, ...bars];
        before = older.nextBefore;
      }
      return dayCloses(bars);
    },
    staleTime: STALE_MS,
    enabled,
  });
}

export interface InvestorTotals {
  readonly unit: "amount" | "shares";
  readonly days: readonly InvestorNet[];
}

export function useInvestorTotals(code: SymbolCode, enabled: boolean) {
  const visitor = useIsVisitor();
  const origin = useServerClock((state) => state.serverTimeOrigin);
  const today = kstIsoDate(Math.floor(serverNow(origin) / 1000));
  return useQuery({
    queryKey: ["stock-page", "investors", code, today, visitor],
    queryFn: async ({ signal }): Promise<InvestorTotals> => {
      const from = shiftDays(today, -INVESTOR_SPAN_DAYS);
      const { days } = visitor ? await fetchInvestorNetShares(code, from, today, signal) : await fetchInvestorDays(code, from, today, "amount", signal);
      return { unit: visitor ? "shares" : "amount", days: cumulativeNet(days) };
    },
    staleTime: STALE_MS,
    enabled,
  });
}

async function fetchPeerRates(peers: ThemePeers, signal: AbortSignal): Promise<readonly PeerRate[]> {
  const waiting = [...peers.members];
  const found: PeerRate[] = [];
  const takeNext = async (): Promise<void> => {
    for (let member = waiting.shift(); member !== undefined; member = waiting.shift()) {
      const { bars, current } = await fetchBarsPage({ symbol: member.symbol, venue: "krx", period: "D", limit: PEER_DAYS + 1 }, signal);
      const rate = rateOverDays((current === null ? bars : [...bars, current]).map((bar) => bar.c));
      if (rate !== null) found.push({ code: member.symbol, name: member.name, rate });
    }
  };
  await Promise.all(Array.from({ length: PEERS_AT_ONCE }, takeNext));
  return found.toSorted((a, b) => b.rate - a.rate);
}

export function useThemePeers(code: SymbolCode, enabled: boolean) {
  const visitor = useIsVisitor();
  const venue = useVenue();
  const board = useQuery({ ...heatmapBoardQuery(venue, "rate"), refetchInterval: false, enabled: enabled && !visitor });
  const peers = board.data === undefined ? null : themePeers(board.data.themes, code);
  const rates = useQuery({
    queryKey: ["stock-page", "peers", code, peers?.members.map(({ symbol }) => symbol).toSorted().join(",")],
    queryFn: ({ signal }) => fetchPeerRates(peers!, signal),
    staleTime: STALE_MS,
    enabled: enabled && peers !== null,
  });
  return { peers, rates: rates.data };
}
