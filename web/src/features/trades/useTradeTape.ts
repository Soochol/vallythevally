import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { SubErrorCode } from "../../api/generated/SubErrorCode";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TradeTape } from "../../api/generated/TradeTape";
import type { TradeTapeOlder } from "../../api/generated/TradeTapeOlder";
import type { Venue } from "../../api/generated/Venue";
import { getJson } from "../../api/http";
import { withReadRetry } from "../../api/retry";
import { emptyTape, olderTradesPath, type TapeAction, type TapeState, type TapeView, tapeReducer, tradeHistoryPath, visibleEntries } from "../../feed/tradeTape";
import { marketSocket } from "../../stores/realtime";
import { type LiveTapeSocket, useLiveTape } from "../market-window/useLiveTape";

export type HistoryStatus = "loading" | "ready" | "failed";

export interface TradeTapeOptions {
  readonly socket?: LiveTapeSocket;
  readonly active?: boolean;
  readonly historyPages?: number;
  readonly minWon?: number;
  readonly olderRows?: number;
}

export interface TradeTapeFeed {
  readonly state: TapeState;
  readonly venue: Venue;
  readonly view: TapeView;
  readonly history: HistoryStatus;
  readonly historyDone: boolean;
  readonly rejected: SubErrorCode | null;
  readonly retry: () => void;
  readonly retryOlder: () => void;
  readonly hold: () => void;
  readonly release: () => void;
}

const resumedTape = (live: TapeState): TapeState => tapeReducer(live, { type: "reset" });

const shownWhileHeld = (held: TapeState, live: TapeState): TapeState => ({ ...held, liveTotals: live.liveTotals });

function useOlderTradePages(code: SymbolCode, venue: Venue, minWon: number, enabled: boolean, dispatch: (action: TapeAction) => void) {
  const inFlightRef = useRef<{ key: string; controller: AbortController } | null>(null);

  useLayoutEffect(() => () => {
    const current = inFlightRef.current;
    if (current !== null) {
      current.controller.abort();
      inFlightRef.current = null;
      dispatch({ type: "older-abort" });
    }
  }, [code, venue, minWon, enabled, dispatch]);

  return useCallback(
    (untilSecond: number, floorWon: number, cursor?: string) => {
      if (!enabled) return;
      const key = `${code}:${venue}:${untilSecond}:${floorWon}:${cursor ?? ""}`;
      if (inFlightRef.current?.key === key) return;
      if (inFlightRef.current !== null) {
        inFlightRef.current.controller.abort();
        inFlightRef.current = null;
      }
      const controller = new AbortController();
      inFlightRef.current = { key, controller };
      dispatch({ type: "older-start", untilSecond, floorWon });
      withReadRetry((s) => getJson<TradeTapeOlder>(olderTradesPath(code, venue, untilSecond, floorWon, cursor), s), controller.signal).then(
        (page) => {
          if (controller.signal.aborted) return;
          if (inFlightRef.current?.controller === controller) inFlightRef.current = null;
          dispatch({ type: "older", page, floorWon, untilSecond });
        },
        () => {
          if (controller.signal.aborted) return;
          if (inFlightRef.current?.controller === controller) inFlightRef.current = null;
          dispatch(cursor !== undefined ? { type: "older-failed", untilSecond, floorWon, cursor } : { type: "older-failed", untilSecond, floorWon });
        },
      );
    },
    [code, venue, enabled, dispatch],
  );
}

export function useTradeTape(
  code: SymbolCode,
  venue: Venue,
  { socket = marketSocket, active = true, historyPages, minWon = 0, olderRows }: TradeTapeOptions = {},
): TradeTapeFeed {
  const tape = useLiveTape<TapeState>({
    socket,
    request: { symbol: code, kind: "trades", venue },
    sourceKey: `${code}:${venue}`,
    active,
    empty: emptyTape,
    resumed: resumedTape,
    received: (event, live) => (event.type === "feed_trades" ? tapeReducer(live, { type: "live", trades: event.trades, receivedAt: Date.now() }) : live),
    shownWhileHeld,
  });
  const { fold, settle } = tape;
  const state = tape.shown;
  const dispatch = useCallback(
    (action: TapeAction) => (action.type === "history" ? settle((live) => tapeReducer(live, action)) : fold((live) => tapeReducer(live, action))),
    [fold, settle],
  );
  const hold = useCallback(() => dispatch({ type: "hold" }), [dispatch]);
  const release = useCallback(() => dispatch({ type: "release" }), [dispatch]);

  const [history, setHistory] = useState<HistoryStatus>("loading");
  const [historyDone, setHistoryDone] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const minWonRef = useRef(minWon);
  minWonRef.current = minWon;
  const retry = useCallback(() => {
    setHistory("loading");
    setHistoryDone(false);
    setAttempt((count) => count + 1);
  }, []);
  const [source, setSource] = useState({ code, venue });
  if (source.code !== code || source.venue !== venue) {
    setSource({ code, venue });
    setHistory("loading");
    setHistoryDone(false);
  }

  useEffect(() => {
    if (!active) return;
    setHistory("loading");
    setHistoryDone(false);
    const floorWon = minWonRef.current;
    const controller = new AbortController();
    const settleHistory = (body: TradeTape) => {
      dispatch({ type: "history", tape: body, floorWon });
      setHistory("ready");
    };
    const failHistory = () => {
      settle();
      setHistory("failed");
      setHistoryDone(true);
    };
    const fetchTape = (pages?: number, retries = true) => {
      const load = (s?: AbortSignal) => getJson<TradeTape>(tradeHistoryPath(code, venue, pages, floorWon), s);
      return retries ? withReadRetry(load, controller.signal) : load(controller.signal);
    };
    if (historyPages !== undefined) {
      fetchTape(historyPages).then(
        (body) => {
          if (controller.signal.aborted) return;
          settleHistory(body);
          setHistoryDone(true);
        },
        () => {
          if (!controller.signal.aborted) failHistory();
        },
      );
    } else {
      let fullSettled = false;
      fetchTape(1, false).then(
        (body) => {
          if (controller.signal.aborted) return;
          if (!fullSettled) settleHistory(body);
        },
        () => {},
      );
      fetchTape().then(
        (body) => {
          if (controller.signal.aborted) return;
          fullSettled = true;
          settleHistory(body);
          setHistoryDone(true);
        },
        () => {
          fullSettled = true;
          if (!controller.signal.aborted) failHistory();
        },
      );
    }
    return () => controller.abort();
  }, [code, venue, historyPages, dispatch, settle, attempt, active]);

  const shownVenue = state.historyVenue ?? venue;
  const view = useMemo(() => visibleEntries(state, shownVenue, minWon), [state, shownVenue, minWon]);
  const olderEnabled = active && olderRows !== undefined;
  const loadOlder = useOlderTradePages(code, shownVenue, minWon, olderEnabled, dispatch);
  const bottomRef = useRef(view.bottom);
  bottomRef.current = view.bottom;
  const moreKey = view.bottom.kind === "more" ? `${view.bottom.untilSecond}:${view.bottom.floorWon}:${view.bottom.cursor ?? ""}` : null;
  const wantsOlder = olderRows !== undefined && (view.blocked || view.entries.length < olderRows);
  const requestedMoreKey = useRef<string | null>(null);
  const requestedMinWon = useRef(minWon);

  useEffect(() => {
    if (requestedMinWon.current !== minWon) {
      requestedMinWon.current = minWon;
      requestedMoreKey.current = null;
    }
    if (!olderEnabled || !historyDone) {
      requestedMoreKey.current = null;
      return;
    }
    if (moreKey === null || requestedMoreKey.current === moreKey || !wantsOlder) return;
    const bottom = bottomRef.current;
    if (bottom.kind !== "more") return;
    requestedMoreKey.current = moreKey;
    loadOlder(bottom.untilSecond, bottom.floorWon, bottom.cursor);
  }, [olderEnabled, historyDone, minWon, moreKey, wantsOlder, loadOlder]);

  const retryOlder = useCallback(() => {
    const bottom = bottomRef.current;
    if (bottom.kind === "failed") loadOlder(bottom.untilSecond, bottom.floorWon, bottom.cursor);
  }, [loadOlder]);

  return { state, venue: shownVenue, view, history, historyDone, rejected: tape.rejected, retry, retryOlder, hold, release };
}
