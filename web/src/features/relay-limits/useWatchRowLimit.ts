import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { usePublicMode } from "../../api/serverMode";
import { useDirectUsable, useKeyPresenceStore } from "../../stores/keyPresence";
import { useSymbolRegularClosed } from "../../stores/marketClosed";
import { type RelayLimitReason, useRelayLimit } from "../../stores/relayLimits";
import { useWatchQuote } from "../../stores/watchQuote";
import { useWatchLeaseLimited } from "../watch/watchLease";
import { NO_REALTIME_SEAT_LINE, NO_REALTIME_SEAT_TEXT, NOT_REALTIME_TEXT, notRealtimeLine } from "./copy";
import { useKeylessRelay } from "./useKeylessRelay";

export interface WatchRowLimit {
  readonly quote: Quote | undefined;
  readonly limited: boolean;
  readonly showBadge: boolean;
  readonly label: string;
  readonly line: string;
  readonly badgeReason: RelayLimitReason | undefined;
}

export function useWatchRowLimit(code: SymbolCode): WatchRowLimit {
  const publicMode = usePublicMode();
  const directUsable = useDirectUsable();
  const keyless = useKeylessRelay();
  const reason = useRelayLimit(code);
  const { quote, limited: bookLimited } = useWatchQuote(code);
  const capLimited = useWatchLeaseLimited(code);
  const seatLimited = bookLimited || capLimited || (keyless && reason !== null);
  const regularClosed = useSymbolRegularClosed(seatLimited ? code : null);
  const limited = seatLimited && !regularClosed;
  const usesDirect = publicMode && directUsable;
  const seatOverflowed = useKeyPresenceStore((state) => state.overflow.has(code)) && usesDirect;
  const relayReason = usesDirect ? null : reason;
  const label = seatOverflowed ? NO_REALTIME_SEAT_TEXT : NOT_REALTIME_TEXT;
  const line = seatOverflowed ? NO_REALTIME_SEAT_LINE : notRealtimeLine(relayReason);
  const showBadge = publicMode && limited;
  return { quote, limited, showBadge, label, line, badgeReason: relayReason ?? undefined };
}
