import { type RefObject, useEffect, useState } from "react";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import type { ChartController } from "../../chart/ChartController";
import { axisTextStart } from "../../chart/axisFormat";
import { type LastBarPlace, lastBarPlaceExtension } from "../../chart/lastPricePlace";
import type { WindowId } from "../../layout/kinds";
import { formatCountdown, secondsToBarEnd } from "../../lib/barCountdown";
import { marketSession, tradingHoursForTime } from "../../lib/marketSession";
import { setAxisNote } from "../../stores/axisNotes";
import { useServerMarketClosed } from "../../stores/marketClosed";
import "./ownTrading.css";

const COUNTDOWN_PX = 16;
const LAST_TAG_HALF_PX = 9;
const AXIS_FONT_PX = 12;
const PRICE_X = axisTextStart(AXIS_FONT_PX);

interface Props {
  readonly cellId: WindowId;
  readonly ctl: RefObject<ChartController | null>;
  readonly barSeconds: number;
  readonly regularOnly: boolean;
  readonly axisWidth: number;
}

export function BarCountdown({ cellId, ctl, barSeconds, regularOnly, axisWidth }: Props) {
  const [place, setPlace] = useState<LastBarPlace | null>(null);
  const now = useMarketSessionSeconds(true, true);
  const closed = useServerMarketClosed();
  const hours = useServerCalendarStore((state) => state.tradingHours);
  useEffect(() => ctl.current?.attach(lastBarPlaceExtension(setPlace)), [ctl]);

  const session = marketSession(now, closed, tradingHoursForTime(now, hours));
  const open = session !== "closed" && !(regularOnly && session === "nxtAfter");
  const seconds = place === null || !open ? null : secondsToBarEnd(place.barTime, barSeconds, now);
  const top = place === null || seconds === null || place.y < 0 || place.y > place.paneHeight - COUNTDOWN_PX ? null : place.y + LAST_TAG_HALF_PX;

  useEffect(() => {
    setAxisNote(cellId, "countdown", top === null ? null : { y: top + COUNTDOWN_PX / 2, height: COUNTDOWN_PX });
  }, [cellId, top]);
  useEffect(() => () => setAxisNote(cellId, "countdown", null), [cellId]);

  if (top === null || seconds === null || place === null) return null;
  return (
    <div className="own-countdown num phone:hidden" data-testid="bar-countdown" role="timer" aria-label="봉 남은 시간" style={{ top, left: `calc(100% - ${axisWidth}px)`, height: COUNTDOWN_PX, paddingLeft: PRICE_X, background: place.color }}>
      <span className="own-countdown-price" aria-hidden="true">{place.text}</span>
      <span data-testid="bar-countdown-left">{formatCountdown(seconds)}</span>
    </div>
  );
}
