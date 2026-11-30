import { useCallback, useLayoutEffect, useRef } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { TradeTapeOlder } from "../../api/generated/TradeTapeOlder";
import type { Venue } from "../../api/generated/Venue";
import { getJson } from "../../api/http";
import { OLDER_PAGE_ROWS, type TapeAction } from "./tape";

export const olderTradesPath = (code: SymbolCode, venue: Venue, untilSecond: number, minWon: number, limit = OLDER_PAGE_ROWS): string =>
  `/api/symbols/${encodeURIComponent(code)}/trades/older?venue=${venue}&untilSec=${untilSecond}&minWon=${minWon}&limit=${limit}`;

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
    (untilSecond: number, floorWon: number) => {
      if (!enabled) return;
      const key = `${code}:${venue}:${untilSecond}:${floorWon}`;
      if (inFlightRef.current?.key === key) return;
      if (inFlightRef.current !== null) {
        inFlightRef.current.controller.abort();
        inFlightRef.current = null;
      }
      const controller = new AbortController();
      inFlightRef.current = { key, controller };
      dispatch({ type: "older-start", untilSecond, floorWon });
      getJson<TradeTapeOlder>(olderTradesPath(code, venue, untilSecond, floorWon), controller.signal).then(
        (page) => {
          if (controller.signal.aborted) return;
          if (inFlightRef.current?.controller === controller) inFlightRef.current = null;
          dispatch({ type: "older", page, floorWon, untilSecond });
        },
        () => {
          if (controller.signal.aborted) return;
          if (inFlightRef.current?.controller === controller) inFlightRef.current = null;
          dispatch({ type: "older-failed", untilSecond, floorWon });
        },
      );
    },
    [code, venue, enabled, dispatch],
  );
}
