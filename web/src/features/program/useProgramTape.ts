import { useQuery } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ProgramTradePoint } from "../../api/generated/ProgramTradePoint";
import type { ProgramTradeTimeline } from "../../api/generated/ProgramTradeTimeline";
import type { SubErrorCode } from "../../api/generated/SubErrorCode";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { getJson } from "../../api/http";
import { withReadRetry } from "../../api/retry";
import { serverNow, useServerClock } from "../../api/serverClock";
import { useMarketSourceRevision } from "../../stores/kiwoomLink";
import { marketSocket } from "../../stores/realtime";
import { kstDateOf } from "../brokers/history";
import { type LiveTapeSocket, useLiveTape } from "../market-window/useLiveTape";
import { EMPTY_PROGRAM_LIVE, historyRows, nonZeroChangeLines, olderBottomOf, type ProgramLine, type ProgramLiveState, type ProgramOlderBottom, type ProgramRow, reduceProgramLive, withOlderPoints } from "./program";

const CLOCK_TICK_MS = 60_000;
const PROGRAM_HISTORY_STALE_MS = 15_000;
const PROGRAM_HISTORY_GC_MS = 5 * 60_000;
const OPENING_PROGRAM_ROWS = 301;

export interface ProgramTapeOptions {
  readonly active: boolean;
  readonly socket?: LiveTapeSocket;
  readonly older?: boolean;
}

export type ProgramTapeStatus = "loading" | "failed" | "empty" | "ready";

export interface ProgramTape {
  readonly status: ProgramTapeStatus;
  readonly lines: readonly ProgramLine[];
  readonly trend: readonly number[];
  readonly latest: ProgramRow | undefined;
  readonly droppedLines: number;
  readonly olderBottom: ProgramOlderBottom;
  readonly loadOlder: ((cursor: string) => void) | undefined;
  readonly rejected: SubErrorCode | null;
  readonly retry: () => void;
}

const programTradesPath = (code: SymbolCode): string => `/api/symbols/${encodeURIComponent(code)}/program-trades`;

const olderProgramPath = (code: SymbolCode, cursor: string): string => `${programTradesPath(code)}?cursor=${encodeURIComponent(cursor)}`;

function useKstToday(active: boolean): string {
  const [clockTick, setClockTick] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setClockTick((tick) => tick + 1), CLOCK_TICK_MS);
    return () => clearInterval(timer);
  }, [active]);
  const serverTimeOrigin = useServerClock((s) => s.serverTimeOrigin);
  return useMemo(() => kstDateOf(serverNow(serverTimeOrigin)), [serverTimeOrigin, clockTick, active]);
}

interface OlderProgram {
  readonly anchor: string;
  readonly points: readonly ProgramTradePoint[];
  readonly bottom: ProgramOlderBottom;
}

const NO_POINTS: readonly ProgramTradePoint[] = [];

function useOlderProgramPages(code: SymbolCode, base: ProgramTradeTimeline | undefined, anchor: string) {
  const [held, setHeld] = useState<OlderProgram | null>(null);
  const inFlight = useRef<{ readonly cursor: string; readonly controller: AbortController } | null>(null);
  const current: OlderProgram = held !== null && held.anchor === anchor ? held : { anchor, points: NO_POINTS, bottom: olderBottomOf(base) };

  useEffect(() => () => {
    inFlight.current?.controller.abort();
    inFlight.current = null;
  }, [code, anchor]);

  const load = useCallback(
    (cursor: string) => {
      if (inFlight.current?.cursor === cursor) return;
      inFlight.current?.controller.abort();
      const controller = new AbortController();
      inFlight.current = { cursor, controller };
      setHeld({ anchor, points: current.points, bottom: { kind: "loading", cursor } });
      withReadRetry((signal) => getJson<ProgramTradeTimeline>(olderProgramPath(code, cursor), signal), controller.signal).then(
        (page) => {
          if (controller.signal.aborted) return;
          inFlight.current = null;
          setHeld((previous) => (previous === null || previous.anchor !== anchor ? previous : { anchor, points: [...page.points, ...previous.points], bottom: olderBottomOf(page, cursor) }));
        },
        () => {
          if (controller.signal.aborted) return;
          inFlight.current = null;
          setHeld((previous) => (previous === null || previous.anchor !== anchor ? previous : { ...previous, bottom: { kind: "failed", cursor } }));
        },
      );
    },
    [code, anchor, current.points],
  );

  return { points: current.points, bottom: current.bottom, load };
}

interface ProgramJoin {
  readonly lines: readonly ProgramLine[];
  readonly trend: readonly number[];
  readonly latest: ProgramRow | undefined;
}

function joinHistoryAndLive(history: readonly ProgramRow[], live: ProgramLiveState, isFallbackHistory: boolean): ProgramJoin {
  const historyAhead = !isFallbackHistory && live.latest !== null && history.length > 0 && history.at(-1)!.time > live.latest.time;
  const kept = historyAhead || live.firstLiveTime === null ? history : isFallbackHistory ? [] : history.filter((row) => row.time < live.firstLiveTime!);
  const keptLines = nonZeroChangeLines(kept.map((row): ProgramLine => ({ kind: "row", row })));
  const keptTrend = kept.map((row) => row.netQty);
  if (historyAhead) return { lines: keptLines, trend: keptTrend, latest: kept.at(-1) };
  return {
    lines: live.lines.length === 0 ? keptLines : [...keptLines, ...live.lines],
    trend: live.trend.length === 0 ? keptTrend : [...keptTrend, ...live.trend],
    latest: live.latest ?? kept.at(-1),
  };
}

const resumedProgram = (): ProgramLiveState => EMPTY_PROGRAM_LIVE;

export function useProgramTape(code: SymbolCode, { active, socket = marketSocket, older = false }: ProgramTapeOptions): ProgramTape {
  const today = useKstToday(active);
  const sourceRevision = useMarketSourceRevision();

  const history = useQuery({
    queryKey: ["program-trades", code, today, sourceRevision],
    queryFn: ({ signal }) => getJson<ProgramTradeTimeline>(programTradesPath(code), signal),
    enabled: active,
    staleTime: (query) => {
      const data = query.state.data;
      if (!data || data.points.length === 0) return 0;
      if (data.date != null && data.date !== today) return 0;
      return PROGRAM_HISTORY_STALE_MS;
    },
    gcTime: PROGRAM_HISTORY_GC_MS,
    refetchOnWindowFocus: false,
  });
  const refetchHistory = history.refetch;

  const tape = useLiveTape<ProgramLiveState>({
    socket,
    request: { symbol: code, kind: "program" },
    sourceKey: `${code}:${today}:${sourceRevision}`,
    active,
    empty: EMPTY_PROGRAM_LIVE,
    resumed: resumedProgram,
    received: (event, live) =>
      event.type === "feed_program" && kstDateOf(event.row.t * 1000) === today ? reduceProgramLive(live, { type: "row", row: event.row }) : live,
    reloadHistory: refetchHistory,
  });
  const live = tape.shown;
  const hasLive = live.latest !== null;
  const historyDate = history.data?.date ?? null;
  const isFallbackHistory = historyDate !== null && historyDate !== today;

  const refetchedLiveDay = useRef<string | null>(null);
  useEffect(() => {
    if (!active || !hasLive || !isFallbackHistory) return;
    if (refetchedLiveDay.current === today) return;
    refetchedLiveDay.current = today;
    void refetchHistory();
  }, [active, hasLive, isFallbackHistory, today, refetchHistory]);

  const olderPages = useOlderProgramPages(code, history.data, `${code}:${history.dataUpdatedAt}`);
  const olderRemains = olderPages.bottom.kind !== "end";
  const historyPoints = useMemo(() => withOlderPoints(history.data?.points ?? [], olderPages.points), [history.data, olderPages.points]);
  const past = useMemo(() => historyRows(historyPoints, olderRemains), [historyPoints, olderRemains]);
  const joined = useMemo(() => joinHistoryAndLive(past, live, isFallbackHistory), [past, live, isFallbackHistory]);
  const loadsOlder = older && active && !(isFallbackHistory && live.firstLiveTime !== null);
  const retry = useCallback(() => void refetchHistory(), [refetchHistory]);

  const openingBottom = olderBottomOf(history.data);
  const fillCursor = loadsOlder && olderPages.bottom.kind === "more" && openingBottom.kind === "more" && olderPages.bottom.cursor === openingBottom.cursor && history.data!.points.length < OPENING_PROGRAM_ROWS ? openingBottom.cursor : null;
  const loadOlderPage = olderPages.load;
  useEffect(() => {
    if (fillCursor !== null) loadOlderPage(fillCursor);
  }, [fillCursor, loadOlderPage]);

  const status: ProgramTapeStatus = hasLive ? "ready" : history.isPending ? "loading" : history.isError ? "failed" : past.length === 0 ? "empty" : "ready";

  return {
    status,
    lines: joined.lines,
    trend: joined.trend,
    latest: joined.latest,
    droppedLines: live.droppedLines,
    olderBottom: olderPages.bottom,
    loadOlder: loadsOlder ? olderPages.load : undefined,
    rejected: tape.rejected,
    retry,
  };
}
