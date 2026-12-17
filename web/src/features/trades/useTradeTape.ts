import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { SubErrorCode } from "../../api/generated/SubErrorCode";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TradeTape } from "../../api/generated/TradeTape";
import type { Venue } from "../../api/generated/Venue";
import { getJson } from "../../api/http";
import type { MarketSocketLike } from "../../feed/marketSocket";
import { useFrameFold } from "../../lib/useFrameFold";
import { type FeedGapCause, recordFeedGap } from "../../feed/lossGate";
import { emptyTape, MAX_TAPE_ROWS, type TapeAction, type TapeState, tapeReducer } from "../../feed/tradeTape";

export type HistoryStatus = "loading" | "ready" | "failed";

export const tradeHistoryPath = (code: SymbolCode, venue: Venue, pages?: number, minWon = 0): string =>
  `/api/symbols/${encodeURIComponent(code)}/trades?venue=${venue}&limit=${MAX_TAPE_ROWS}${pages === undefined ? "" : `&pages=${pages}`}${minWon > 0 ? `&min_amount=${minWon}` : ""}`;

interface Held {
  readonly code: SymbolCode;
  readonly venue: Venue;
  readonly tape: TapeState;
  readonly shownUntilHistory: TapeState | null;
}

export function useTradeTape(
  socket: Pick<MarketSocketLike, "subscribeFeed"> & Partial<Pick<MarketSocketLike, "watch">>,
  code: SymbolCode,
  venue: Venue,
  historyPages?: number,
  enabled = true,
  minWon = 0,
) {
  const [held, fold] = useFrameFold<Held>(() => ({ code, venue, tape: emptyTape, shownUntilHistory: null }));
  const state = useMemo(() => {
    if (held.code !== code || held.venue !== venue) return emptyTape;
    return held.shownUntilHistory === null ? held.tape : { ...held.shownUntilHistory, liveTotals: held.tape.liveTotals };
  }, [held, code, venue]);
  const dispatch = useCallback(
    (action: TapeAction) =>
      fold((previous) => {
        const same = previous.code === code && previous.venue === venue;
        const tape = tapeReducer(same ? previous.tape : emptyTape, action);
        const shownUntilHistory = same && action.type !== "history" ? previous.shownUntilHistory : null;
        return { code, venue, tape, shownUntilHistory };
      }),
    [fold, code, venue],
  );
  const resume = useCallback(
    () =>
      fold((previous) =>
        previous.code === code && previous.venue === venue
          ? { code, venue, tape: tapeReducer(previous.tape, { type: "reset" }), shownUntilHistory: previous.shownUntilHistory ?? previous.tape }
          : { code, venue, tape: emptyTape, shownUntilHistory: null },
      ),
    [fold, code, venue],
  );
  const showFreshTape = useCallback(
    () => fold((previous) => (previous.shownUntilHistory === null ? previous : { ...previous, shownUntilHistory: null })),
    [fold],
  );
  const [history, setHistory] = useState<HistoryStatus>("loading");
  const [historyDone, setHistoryDone] = useState(false);
  const [rejected, setRejected] = useState<SubErrorCode | null>(null);
  const [attempt, setAttempt] = useState(0);
  const wasEnabled = useRef(enabled);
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
    setRejected(null);
  }

  useEffect(() => {
    if (!enabled) {
      wasEnabled.current = false;
      return;
    }
    if (!wasEnabled.current) {
      wasEnabled.current = true;
      resume();
      setHistory("loading");
      setHistoryDone(false);
      setRejected(null);
    }
    const gaps = {
      open: (at: number, cause: FeedGapCause) => dispatch({ type: "link", live: false, at, cause }),
      close: (at: number) => dispatch({ type: "link", live: true, at }),
    };
    const stopFeed = socket.subscribeFeed({ symbol: code, kind: "trades", venue }, (event) => {
      if (event.type === "feed_trades") {
        dispatch({ type: "live", trades: event.trades, receivedAt: Date.now() });
      } else if (event.type === "feed_link") {
        recordFeedGap(event, gaps);
      } else if (event.type === "resync") {
        setRejected(null);
        recordFeedGap(event, gaps);
      } else if (event.type === "feed_subscribed") {
        setRejected(null);
      } else if (event.type === "sub_error") {
        setRejected(event.code);
      }
    });
    return () => {
      stopFeed();
    };
  }, [socket, code, venue, dispatch, resume, enabled]);

  useEffect(() => {
    if (!enabled) return;
    const floorWon = minWonRef.current;
    const controller = new AbortController();
    const settle = (tape: TradeTape) => {
      dispatch({ type: "history", tape, floorWon });
      setHistory("ready");
    };
    const fetchTape = (pages?: number) => getJson<TradeTape>(tradeHistoryPath(code, venue, pages, floorWon), controller.signal);
    if (historyPages !== undefined) {
      fetchTape(historyPages).then(
        (tape) => {
          settle(tape);
          setHistoryDone(true);
        },
        () => {
          if (!controller.signal.aborted) {
            showFreshTape();
            setHistory("failed");
            setHistoryDone(true);
          }
        },
      );
    } else {
      let fullSettled = false;
      fetchTape(1).then(
        (tape) => {
          if (!fullSettled) settle(tape);
        },
        () => {},
      );
      fetchTape().then(
        (tape) => {
          fullSettled = true;
          settle(tape);
          setHistoryDone(true);
        },
        () => {
          fullSettled = true;
          if (!controller.signal.aborted) {
            showFreshTape();
            setHistory("failed");
            setHistoryDone(true);
          }
        },
      );
    }
    return () => controller.abort();
  }, [code, venue, historyPages, dispatch, showFreshTape, attempt, enabled]);

  return { state, dispatch, history, historyDone, rejected, retry };
}
