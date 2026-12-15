import type { SymbolCode } from "../../api/generated/SymbolCode";
import { formatClock } from "../market-window/format";
import { useWatchRowLimit } from "./useWatchRowLimit";

export function NotRealtimeBadge({ code }: { code: SymbolCode }) {
  const { quote, showBadge, label, line, badgeReason } = useWatchRowLimit(code);
  if (!showBadge) return null;
  const queriedAt = quote ? formatClock(quote.t) : null;
  const title = queriedAt === null ? line : `${line} · 마지막 조회 ${queriedAt}`;
  return (
    <span
      data-testid="not-realtime-badge"
      data-reason={badgeReason}
      title={title}
      className="inline-flex h-[16px] shrink-0 items-center gap-1 whitespace-nowrap rounded-s bg-raised px-1 text-xs leading-none text-text-3"
    >
      <span>{label}</span>
      {queriedAt !== null && <span data-testid="not-realtime-queried-at">{queriedAt}</span>}
    </span>
  );
}
