import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import type { ViState } from "../../api/generated/ViState";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { type TradingHours, tradingHoursForTime } from "../../lib/marketSession";
import { useKrxCloseFilledAt } from "../../stores/callAuctionSession";
import { isKrxCloseFilledOnDay, kstDayOf, viForExpected } from "../../stores/expectedHistory";
import { useSymbolVi } from "../../stores/symbolVi";
import type { BookView } from "../book/bookModel";
import { visibleExpected } from "../book/sessionWindows";

export interface MarketMoment {
  readonly nowSeconds: UnixSeconds;
  readonly hours: TradingHours;
  readonly krxClosedAt: UnixSeconds | null;
  readonly krxVi: ViState | null;
  readonly nxtVi: ViState | null;
}

export function useMarketMoment(code: SymbolCode, running: boolean): MarketMoment {
  const krxVi = useSymbolVi(code, "krx");
  const nxtVi = useSymbolVi(code, "nxt");
  const nowSeconds = useMarketSessionSeconds(running, krxVi?.active === true || nxtVi?.active === true);
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const krxClosedAt = useKrxCloseFilledAt(code, kstDayOf(nowSeconds), running);
  return useMemo(
    () => ({ nowSeconds, hours: tradingHoursForTime(nowSeconds, tradingHours), krxClosedAt, krxVi, nxtVi }),
    [nowSeconds, tradingHours, krxClosedAt, krxVi, nxtVi],
  );
}

export interface SinglePriceTrading {
  readonly krxClosed: boolean;
  readonly venueVi: ViState | null;
  readonly expected: BookView["expected"];
}

export function singlePriceTradingOf(view: Pick<BookView, "t" | "expected"> | null, venue: Venue, nxtEnabled: boolean, moment: MarketMoment): SinglePriceTrading {
  const { nowSeconds, hours, krxClosedAt, krxVi, nxtVi } = moment;
  const frameAt = view?.t ?? null;
  const krxClosed = isKrxCloseFilledOnDay(krxClosedAt, nowSeconds, hours);
  const frameKrxClosed = krxClosed && krxClosedAt !== null && frameAt !== null && frameAt >= krxClosedAt;
  const venueVi = viForExpected(venue, krxVi, nxtVi, nowSeconds, frameAt, krxClosed, frameKrxClosed, hours);
  const expected = view === null ? null : visibleExpected(frameAt, nowSeconds, view.expected, venueVi, venue, nxtEnabled, krxClosedAt, hours);
  return { krxClosed, venueVi, expected };
}
