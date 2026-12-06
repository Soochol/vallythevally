import type { SymbolCode } from "../../api/generated/SymbolCode";
import { useRelayLimit } from "../../stores/relayLimits";
import { useWatchQuote } from "../../stores/watchQuote";
import { formatClock } from "../market-window/format";
import { NOT_REALTIME_TEXT, notRealtimeLine } from "./copy";
import { useKeylessRelay } from "./useKeylessRelay";

export function NotRealtimeBadge({ code }: { code: SymbolCode }) {
  const keyless = useKeylessRelay();
  const reason = useRelayLimit(code);
  const { quote } = useWatchQuote(code);
  if (!keyless || reason === null) return null;
  const queriedAt = quote ? formatClock(quote.t) : null;
  return (
    <span
      data-testid="not-realtime-badge"
      data-reason={reason}
      title={queriedAt === null ? notRealtimeLine(reason) : `${notRealtimeLine(reason)} · 마지막 조회 ${queriedAt}`}
      className="inline-flex h-[16px] shrink-0 items-center gap-1 whitespace-nowrap rounded-s border border-line px-[3px] text-xs leading-none text-text-3"
    >
      <span>{NOT_REALTIME_TEXT}</span>
      {queriedAt !== null && <span data-testid="not-realtime-queried-at">{queriedAt}</span>}
    </span>
  );
}
