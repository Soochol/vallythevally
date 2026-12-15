import type { Quote } from "../../api/generated/Quote";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { usePublicMode } from "../../api/serverMode";
import { useDirectUsable } from "../../stores/keyPresence";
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
  const directLimited = publicMode && directUsable;
  const label = directLimited ? NO_REALTIME_SEAT_TEXT : NOT_REALTIME_TEXT;
  const line = directLimited ? NO_REALTIME_SEAT_LINE : notRealtimeLine(reason);
  const showBadge = publicMode && limited;
  const badgeReason = directLimited ? undefined : (reason ?? undefined);
  return { quote, limited, showBadge, label, line, badgeReason };
}
