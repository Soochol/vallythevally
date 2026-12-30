import { type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject, useEffect, useMemo, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import type { SymbolKind } from "../../api/generated/SymbolKind";
import { type AlertLevelsHandle, alertLevelsExtension, type AlertLevelsPlace } from "../../chart/alertLevels";
import type { ChartController } from "../../chart/ChartController";
import { rateFromLast } from "../../chart/priceLink";
import { formatPercent, formatPrice } from "../../lib/format";
import { formatKstClock } from "../../lib/time";
import { createValueStore, useStoreValue } from "../../lib/valueStore";
import { useDrawingSession } from "../../stores/drawingSession";
import { type AlertSide, isRung, isUnseen, isWaiting, movePriceAlert, type PriceAlert, removePriceAlert, sideFrom, usePriceAlertsStore } from "../../stores/priceAlerts";
import { BellIcon, CloseIcon } from "../../ui/icons";
import { LEAVING_TEXT } from "./alertText";
import { useCurrentPrice, useQuotesOf } from "./currentPrice";
import { RearmButton } from "./RearmButton";
import { useRingingStore } from "./ringing";
import "./priceAlerts.css";

const NEAR_FLOOR = 0.35;
const NEAR_PER_PERCENT = 0.9;
const NO_PLACE: AlertLevelsPlace = { tops: new Map(), paneHeight: 0 };

interface Props {
  readonly ctl: RefObject<ChartController | null>;
  readonly symbol: SymbolCode;
  readonly kind: SymbolKind | null;
  readonly axisWidth: number;
}

interface Drag {
  readonly id: string;
  readonly price: number;
}

type LineStyle = CSSProperties & { readonly "--pa-near": string };

export function PriceAlertLines({ ctl, symbol, kind, axisWidth }: Props) {
  const alerts = usePriceAlertsStore((s) => s.alerts);
  const ringing = useRingingStore((s) => s.queue);
  const drawing = useDrawingSession((s) => s.tool !== null || s.mode !== null);
  const [places] = useState(() => createValueStore(NO_PLACE));
  const [drag, setDrag] = useState<Drag | null>(null);
  const last = useCurrentPrice(symbol);
  const place = useStoreValue(places, (value) => value);
  const handle = useRef<AlertLevelsHandle | null>(null);
  const shown = useMemo(() => alerts.filter((alert) => alert.code === symbol && (isWaiting(alert) || isUnseen(alert))), [alerts, symbol]);
  useQuotesOf(shown.length === 0 ? [] : [symbol]);
  const priceOf = (alert: PriceAlert) => (drag?.id === alert.id ? drag.price : alert.price);
  const prices = shown.map(priceOf).join();

  useEffect(() => {
    const controller = ctl.current;
    if (!controller) return;
    const detach = controller.attach(alertLevelsExtension(places.set, (ready) => { handle.current = ready; }));
    return () => {
      handle.current = null;
      detach();
    };
  }, [ctl, places, symbol]);

  useEffect(() => {
    handle.current?.show(prices === "" ? [] : prices.split(",").map(Number));
  }, [prices, symbol]);

  const startDrag = (alert: PriceAlert, event: ReactPointerEvent<HTMLDivElement>) => {
    if (!isWaiting(alert) || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.currentTarget.setPointerCapture(event.pointerId);
    setDrag({ id: alert.id, price: alert.price });
  };
  const moveDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag === null) return;
    const price = handle.current?.priceAt(event.clientY, kind) ?? null;
    if (price !== null && price !== last && price !== drag.price) setDrag({ ...drag, price });
  };
  const endDrag = (alert: PriceAlert) => {
    if (drag !== null && drag.price !== alert.price && last !== null) movePriceAlert(alert.id, drag.price, last);
    setDrag(null);
  };

  return (
    <div className="pa-lines phone:hidden" data-chart-control data-inert={drawing ? "" : undefined} style={{ height: place.paneHeight }}>
      {shown.map((alert) => {
        const price = priceOf(alert);
        const top = place.tops.get(price) ?? handle.current?.topOf(price) ?? null;
        if (top === null || top < 0 || top > place.paneHeight) return null;
        const rate = rateFromLast(price, last);
        const side: AlertSide = isWaiting(alert) && last !== null ? sideFrom(price, last) ?? alert.side : alert.side;
        const lit = ringing.some((entry) => entry.kind === "price" && entry.alert.id === alert.id);
        const style: LineStyle = { top, "--pa-near": String(rate === null ? NEAR_FLOOR : Math.max(NEAR_FLOOR, 1 - Math.abs(rate) * NEAR_PER_PERCENT)) };
        return (
          <div
            key={alert.id}
            className="pa-line"
            data-testid="price-alert-line"
            data-price={price}
            data-side={side}
            data-state={isWaiting(alert) ? "waiting" : lit ? "lit" : "rung"}
            data-dragging={drag?.id === alert.id ? "" : undefined}
            style={style}
            onPointerDown={(event) => startDrag(alert, event)}
            onPointerMove={moveDrag}
            onPointerUp={() => endDrag(alert)}
            onPointerCancel={() => setDrag(null)}
          >
            <i className="pa-line-rule" style={{ right: axisWidth }} />
            {lit && <i className="pa-line-bloom" style={{ right: axisWidth }} />}
            <div className="pa-line-note" style={{ right: axisWidth }}>
              {isRung(alert) ? (
                <>
                  울림 {formatKstClock(Math.floor(alert.ring.atMs / 1_000))}
                  <RearmButton alert={alert} className="pa-line-rearm" />
                </>
              ) : alert.leaving && drag?.id !== alert.id ? LEAVING_TEXT : rate !== null && formatPercent(rate)}
              <button type="button" className="pa-line-remove" aria-label={`${formatPrice(price, false)}원 알림 지우기`} onPointerDown={(event) => event.stopPropagation()} onClick={() => removePriceAlert(alert.id)}><CloseIcon size={10} /></button>
            </div>
            <div className="pa-line-tag num" style={{ width: axisWidth }}><BellIcon size={12} />{formatPrice(price, false)}</div>
          </div>
        );
      })}
    </div>
  );
}
