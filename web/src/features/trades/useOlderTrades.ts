import { useCallback, useLayoutEffect, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TradeTapeOlder } from "../../api/generated/TradeTapeOlder";
import type { Venue } from "../../api/generated/Venue";
import { getJson } from "../../api/http";
import { withReadRetry } from "../../api/retry";
import { OLDER_PAGE_ROWS, type TapeAction } from "../../feed/tradeTape";

export const olderTradesPath = (code: SymbolCode, venue: Venue, untilSecond: number, minWon: number, limit = OLDER_PAGE_ROWS, cursor?: string): string =>
  `/api/symbols/${encodeURIComponent(code)}/trades/older?venue=${venue}&untilSec=${untilSecond}&minWon=${minWon}&limit=${limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;

export function useOlderTrades(
  code: SymbolCode,
  venue: Venue,
  minWon: number,
  enabled: boolean,
  dispatch: (action: TapeAction) => void,
) {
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
      withReadRetry(
        (s) => getJson<TradeTapeOlder>(olderTradesPath(code, venue, untilSecond, floorWon, OLDER_PAGE_ROWS, cursor), s),
        controller.signal,
      ).then(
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
