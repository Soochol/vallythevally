import { useEffect, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import type { LastTrade } from "../../feed/tradeTape";
import { useVenueTrade } from "../../stores/liveExpected";
import { marketSocket } from "../../stores/realtime";

export interface VenueLastTrade extends LastTrade {
  readonly previousClose: number | null;
}

interface Held {
  readonly code: SymbolCode;
  readonly venue: Venue;
  readonly trade: LastTrade | null;
}

export function useVenueLastTrade(code: SymbolCode, venue: Venue, enabled: boolean): VenueLastTrade | null {
  const quote = useVenueTrade(code, venue, enabled);
  const [held, setHeld] = useState<Held>({ code, venue, trade: null });
  useEffect(() => {
    if (!enabled) return;
    return marketSocket.subscribeFeed({ symbol: code, kind: "trades", venue }, (message) => {
      if (message.type !== "feed_trades") return;
      const newest = message.trades.reduce<LastTrade | null>((latest, trade) => (latest === null || trade.t >= latest.t ? { price: trade.price, t: trade.t } : latest), null);
      if (newest !== null) setHeld({ code, venue, trade: newest });
    });
  }, [code, venue, enabled]);
  const tape = held.code === code && held.venue === venue ? held.trade : null;
  const quotedAt = quote === null ? 0 : Math.floor(quote.atMs / 1000);
  if (quote !== null && quote.price > 0 && (tape === null || quotedAt >= tape.t)) return { price: quote.price, t: quotedAt, previousClose: quote.previousClose > 0 ? quote.previousClose : null };
  return tape === null ? null : { ...tape, previousClose: null };
}
