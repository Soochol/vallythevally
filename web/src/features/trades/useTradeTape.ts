import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { FeedCloseReason } from "../../api/generated/contract/FeedCloseReason";
import type { SubErrorCode } from "../../api/generated/SubErrorCode";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TradeTape } from "../../api/generated/TradeTape";
import type { Venue } from "../../api/generated/Venue";
import { getJson } from "../../api/http";
import type { MarketSocketLike } from "../../api/socket";
import { useFrameFold } from "../../lib/useFrameFold";
import { useFeedDownSince } from "../market-window/feedStatus";
import { recordFeedGap } from "../../feed/lossGate";
import { capRetainedRows, emptyTape, MAX_TAPE_ROWS, type TapeAction, type TapeState, tapeReducer } from "./tape";

export type HistoryStatus = "loading" | "ready" | "failed";

export interface TapeLimits {
  readonly historyRows?: number;
  readonly retainRows?: number;
}

export const tradeHistoryPath = (code: SymbolCode, venue: Venue, pages?: number, minWon = 0, historyRows = MAX_TAPE_ROWS): string =>
  `/api/symbols/${encodeURIComponent(code)}/trades?venue=${venue}&limit=${historyRows}${pages === undefined ? "" : `&pages=${pages}`}${minWon > 0 ? `&min_amount=${minWon}` : ""}`;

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
  limits?: TapeLimits,
) {
  const historyRows = limits?.historyRows;
  const retainRows = limits?.retainRows;
  const [held, fold] = useFrameFold<Held>(() => ({ code, venue, tape: emptyTape, shownUntilHistory: null }));
  const state = useMemo(() => {
    if (held.code !== code || held.venue !== venue) return emptyTape;
    return held.shownUntilHistory === null ? held.tape : { ...held.shownUntilHistory, liveTotals: held.tape.liveTotals };
  }, [held, code, venue]);
  const dispatch = useCallback(
    (action: TapeAction) =>
      fold((previous) => {
        const same = previous.code === code && previous.venue === venue;
        const reduced = tapeReducer(same ? previous.tape : emptyTape, action);
        const tape = retainRows === undefined ? reduced : capRetainedRows(reduced, retainRows);
        const shownUntilHistory = same && action.type !== "history" ? previous.shownUntilHistory : null;
        return { code, venue, tape, shownUntilHistory };
      }),
    [fold, code, venue, retainRows],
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
  const [linkLive, setLinkLive] = useState(true);
  const [downReason, setDownReason] = useState<FeedCloseReason | null>(null);
  const [socketOpen, setSocketOpen] = useState(true);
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
    setLinkLive(true);
    setDownReason(null);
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
      setLinkLive(true);
      setDownReason(null);
    }
    const gaps = {
      open: (at: number) => dispatch({ type: "link", live: false, at }),
      close: (at: number) => dispatch({ type: "link", live: true, at }),
    };
    const stopWatch = socket.watch?.((connection) => setSocketOpen(connection.socket === "open"));
    const stopFeed = socket.subscribeFeed({ symbol: code, kind: "trades", venue }, (event) => {
      if (event.type === "feed_trades") {
        setLinkLive(true);
        setDownReason(null);
        dispatch({ type: "live", trades: event.trades, receivedAt: Date.now() });
      } else if (event.type === "feed_link") {
        setLinkLive(event.link !== "lost");
        setDownReason(event.link === "lost" ? (event.reason ?? null) : null);
        recordFeedGap(event, gaps);
      } else if (event.type === "resync") {
        setRejected(null);
        setDownReason(null);
        recordFeedGap(event, gaps);
      } else if (event.type === "feed_subscribed") {
        setLinkLive(true);
        setDownReason(null);
        setRejected(null);
      } else if (event.type === "sub_error") {
        setRejected(event.code);
      }
    });
    return () => {
      stopWatch?.();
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
    const fetchTape = (pages?: number) => getJson<TradeTape>(tradeHistoryPath(code, venue, pages, floorWon, historyRows), controller.signal);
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
  }, [code, venue, historyPages, historyRows, dispatch, showFreshTape, attempt, enabled]);

  const connected = socketOpen && linkLive;
  const downSince = useFeedDownSince(connected);
  return { state, dispatch, history, historyDone, rejected, connected, downSince, downReason: linkLive ? null : downReason, retry };
}
