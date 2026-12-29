import type { SymbolInfo } from "../../api/generated/SymbolInfo";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { tradingHoursForTime } from "../../lib/marketSession";
import { etfOrEtnAfterHoursText, isEtfOrEtnAfterHours } from "../order/holdingSummary";
import type { OrderSession } from "../order/useOrderSession";
import { useLiveGate } from "../workspace/windowVisibility";

const FALLBACK_BLOCK_TEXT = "지금은 주문할 수 없습니다";

export function useSessionBlock({ access, writable }: Pick<OrderSession, "access" | "writable">, info: SymbolInfo | undefined): string | null {
  const now = useMarketSessionSeconds(useLiveGate(), true);
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  if (!writable) return access.reason ?? FALLBACK_BLOCK_TEXT;
  const hours = tradingHoursForTime(now, tradingHours);
  return isEtfOrEtnAfterHours(now, info ?? null, hours) ? etfOrEtnAfterHoursText(hours) : null;
}
