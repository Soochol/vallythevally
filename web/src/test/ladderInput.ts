import { kstIsoDate } from "../lib/kst";
import { DEFAULT_TRADING_HOURS } from "../lib/marketSession";
import { WEEKDAY_CALENDAR } from "../lib/tradingCalendar";
import type { LadderMarketInput } from "../features/market-window/ladderMarket";
import type { MarketMoment } from "../features/market-window/marketMoment";

type Given = Pick<LadderMarketInput, "book" | "lastPrice" | "previousClose"> & Partial<LadderMarketInput> & Pick<MarketMoment, "nowSeconds"> & Partial<MarketMoment>;

export const ladderInput = ({ nowSeconds, hours = DEFAULT_TRADING_HOURS, calendar = { ...WEEKDAY_CALENDAR, tradingHours: { [kstIsoDate(nowSeconds).replaceAll("-", "")]: hours } }, krxClosedAt = null, krxVi = null, nxtVi = null, ...given }: Given): LadderMarketInput => ({
  fundamentals: undefined,
  symbolKind: "common",
  venue: "combined",
  nxtEnabled: false,
  replay: { kind: "live" },
  replayEnabled: false,
  skipSpreadGap: false,
  awaitingOpening: false,
  moment: { nowSeconds, hours, calendar, krxClosedAt, krxVi, nxtVi },
  ...given,
});
