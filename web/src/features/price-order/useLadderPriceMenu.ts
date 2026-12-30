import { useCallback, useEffect, useRef, useState } from "react";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import type { Rect } from "../../ui/position";
import type { PriceRequest } from "./chartOrder";

export interface LadderPriceMenuState {
  readonly request: PriceRequest | null;
  readonly onPriceMenu: ((price: number, anchor: Rect) => void) | undefined;
  readonly close: () => void;
}

export function useLadderPriceMenu(live: boolean): LadderPriceMenuState {
  const enabled = useMediaQuery(DESKTOP_QUERY) && live;
  const seq = useRef(0);
  const [request, setRequest] = useState<PriceRequest | null>(null);
  const open = useCallback((price: number, anchor: Rect) => {
    seq.current += 1;
    setRequest({ seq: seq.current, price, anchor });
  }, []);
  const close = useCallback(() => setRequest(null), []);
  useEffect(() => {
    if (!enabled) setRequest(null);
  }, [enabled]);
  return { request: enabled ? request : null, onPriceMenu: enabled ? open : undefined, close };
}
