import type { CSSProperties } from "react";
import { rateFromLast } from "../../chart/priceLink";
import { formatPrice, formatUnsignedPercent } from "../../lib/format";
import { useAlertCenterStore } from "../../stores/alertCenter";
import { type AlertSide, type PriceAlert, removePriceAlert } from "../../stores/priceAlerts";
import { CloseIcon } from "../../ui/icons";
import { useSendSymbol } from "../pages/sendSymbol";
import { useCurrentPrice } from "../price-alerts/currentPrice";

const FAR_PERCENT = 10;
const REMAINING_TEXT: Readonly<Record<AlertSide, string>> = { up: "더 오르면 울림", down: "더 내리면 울림" };

const remainingPercent = (side: AlertSide, rate: number): number => (side === "up" ? rate : -rate);
const nearness = (remaining: number): number => Math.min(1, Math.max(0, 1 - remaining / FAR_PERCENT));

function WaitingRow({ alert }: { readonly alert: PriceAlert }) {
  const send = useSendSymbol();
  const close = useAlertCenterStore((s) => s.close);
  const last = useCurrentPrice(alert.code);
  const rate = rateFromLast(alert.price, last);
  const remaining = rate === null ? null : remainingPercent(alert.side, rate);
  const open = () => {
    close();
    send({ code: alert.code, name: alert.name });
  };
  return (
    <li className="al-wait" data-side={alert.side} style={remaining === null ? undefined : ({ "--al-near": nearness(remaining) } as CSSProperties)}>
      <div className="al-wait-head">
        <button type="button" className="al-wait-name" data-opens-chart="" onClick={open}>{alert.name}</button>
        <button type="button" className="icon-btn al-remove" aria-label={`${alert.name} ${formatPrice(alert.price, false)}원 알림 지우기`} onClick={() => removePriceAlert(alert.id)}>
          <CloseIcon size={12} />
        </button>
        <b className="al-wait-price num">{formatPrice(alert.price, false)}</b>
      </div>
      <div className="al-near" aria-hidden="true">{remaining !== null && <span className="al-near-dot" data-testid="alert-near-dot" />}</div>
      <div className="al-wait-foot num">
        {last !== null && remaining !== null && (
          <>
            <span>지금 {formatPrice(last, false)}</span>
            <span>{formatUnsignedPercent(remaining)} {remaining < 0 ? "지남" : REMAINING_TEXT[alert.side]}</span>
          </>
        )}
      </div>
    </li>
  );
}

export function WaitingList({ alerts }: { readonly alerts: readonly PriceAlert[] }) {
  if (alerts.length === 0) return <p className="al-empty">차트 가격축 옆 +를 눌러 알림을 겁니다</p>;
  return <ul className="al-list">{alerts.map((alert) => <WaitingRow key={alert.id} alert={alert} />)}</ul>;
}
