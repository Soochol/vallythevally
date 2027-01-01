import { useMemo } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { UnixSeconds } from "../../api/generated/UnixSeconds";
import type { Venue } from "../../api/generated/Venue";
import type { ViState } from "../../api/generated/ViState";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { type AuctionMarket, notBeforeKrxClose, viForExpected } from "../../lib/callAuction";
import { kstDay } from "../../lib/kst";
import { type TradingHours, tradingHoursForTime } from "../../lib/marketSession";
import type { TradingCalendar } from "../../lib/tradingCalendar";
import { useKrxCloseFilledAt } from "../../stores/callAuctionSession";
import { useTradingCalendar } from "../../stores/tradingCalendar";
import { useSymbolVi } from "../../stores/symbolVi";
import type { BookView } from "../book/bookModel";
import { visibleExpected } from "../book/sessionWindows";

export interface MarketMoment {
  readonly nowSeconds: UnixSeconds;
  readonly hours: TradingHours;
  readonly calendar: TradingCalendar;
  readonly krxClosedAt: UnixSeconds | null;
  readonly krxVi: ViState | null;
  readonly nxtVi: ViState | null;
}

export function useMarketMoment(code: SymbolCode, running: boolean): MarketMoment {
  const krxVi = useSymbolVi(code, "krx");
  const nxtVi = useSymbolVi(code, "nxt");
  const nowSeconds = useMarketSessionSeconds(running, krxVi?.active === true || nxtVi?.active === true);
  const calendar = useTradingCalendar();
  const krxClosedAt = useKrxCloseFilledAt(code, kstDay(nowSeconds), running);
  return useMemo(
    () => ({ nowSeconds, hours: tradingHoursForTime(nowSeconds, calendar.tradingHours), calendar, krxClosedAt, krxVi, nxtVi }),
    [nowSeconds, calendar, krxClosedAt, krxVi, nxtVi],
  );
}

export interface SinglePriceTrading {
  readonly auctionMarket: AuctionMarket;
  readonly venueVi: ViState | null;
  readonly expected: BookView["expected"];
}

export function singlePriceTradingOf(view: Pick<BookView, "t" | "expected"> | null, venue: Venue, nxtEnabled: boolean, moment: MarketMoment): SinglePriceTrading {
  const { nowSeconds, calendar, krxClosedAt, krxVi, nxtVi } = moment;
  const auctionMarket = { venue, nxtEnabled, krxClosedAt, calendar };
  const frameAt = view?.t ?? null;
  const shownTimes = [notBeforeKrxClose(nowSeconds, krxClosedAt), ...(frameAt === null ? [] : [frameAt])];
  const venueVi = viForExpected(krxVi, nxtVi, shownTimes, auctionMarket);
  const expected = view === null ? null : visibleExpected(frameAt, nowSeconds, view.expected, venueVi, auctionMarket);
  return { auctionMarket, venueVi, expected };
}
