import { useEffect, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { Venue } from "../../api/generated/Venue";
import type { LastTrade } from "../../feed/tradeTape";
import { marketSocket } from "../../stores/realtime";

interface Held {
  readonly code: SymbolCode;
  readonly venue: Venue;
  readonly trade: LastTrade | null;
}

export function useVenueLastTrade(code: SymbolCode, venue: Venue, enabled: boolean): LastTrade | null {
  const [held, setHeld] = useState<Held>({ code, venue, trade: null });
  useEffect(() => {
    if (!enabled) return;
    return marketSocket.subscribeFeed({ symbol: code, kind: "trades", venue }, (message) => {
      if (message.type !== "feed_trades") return;
      const newest = message.trades.reduce<LastTrade | null>((latest, trade) => (latest === null || trade.t >= latest.t ? { price: trade.price, t: trade.t } : latest), null);
      if (newest !== null) setHeld({ code, venue, trade: newest });
    });
  }, [code, venue, enabled]);
  return held.code === code && held.venue === venue ? held.trade : null;
}
