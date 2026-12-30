import type { CSSProperties } from "react";
import { formatPrice, formatUnsignedPercent } from "../../lib/format";
import { useAlertCenterStore } from "../../stores/alertCenter";
import { type AlertSide, type PriceAlert, removePriceAlert } from "../../stores/priceAlerts";
import { CloseIcon } from "../../ui/icons";
import { useSendSymbol } from "../pages/sendSymbol";
import { LEAVING_TEXT } from "../price-alerts/alertText";
import { useCurrentPrice } from "../price-alerts/currentPrice";
import { remainingTo } from "./nearestFirst";

const FAR_PERCENT = 10;
const DIRECTION_TEXT: Readonly<Record<AlertSide, string>> = { up: "오르면", down: "내리면" };

const nearness = (remaining: number): number => Math.min(1, Math.max(0, 1 - remaining / FAR_PERCENT));

interface Props {
  readonly alerts: readonly PriceAlert[];
  readonly slim: boolean;
}

function WaitingRow({ alert, slim }: { readonly alert: PriceAlert; readonly slim: boolean }) {
  const send = useSendSymbol();
  const close = useAlertCenterStore((s) => s.close);
  const last = useCurrentPrice(alert.code);
  const remaining = remainingTo(alert, last);
  const distance = alert.leaving ? LEAVING_TEXT : remaining === null ? null : `${formatUnsignedPercent(remaining)} ${remaining < 0 ? "지남" : DIRECTION_TEXT[alert.side]}`;
  const price = formatPrice(alert.price, false);
  const open = () => {
    close();
    send({ code: alert.code, name: alert.name });
  };
  return (
    <li className="al-wait" data-side={alert.side} data-slim={slim ? "" : undefined} style={remaining === null ? undefined : ({ "--al-near": nearness(remaining) } as CSSProperties)}>
      <button type="button" className="al-wait-main" data-opens-chart="" onClick={open}>
        <span className="al-wait-name">{alert.name}</span>
        <b className="al-wait-price num">{price}</b>
        {!slim && last !== null && (
          <>
            <span className="al-near" aria-hidden="true"><span className="al-near-dot" data-testid="alert-near-dot" /></span>
            <span className="al-wait-now num">지금 {formatPrice(last, false)}</span>
          </>
        )}
        {(slim || distance !== null) && <span className="al-wait-left num">{distance}</span>}
      </button>
      <button type="button" className="icon-btn al-remove" aria-label={`${alert.name} ${price}원 알림 지우기`} onClick={() => removePriceAlert(alert.id)}>
        <CloseIcon size={12} />
      </button>
    </li>
  );
}

export function WaitingList({ alerts, slim }: Props) {
  return <ul className="al-list">{alerts.map((alert) => <WaitingRow key={alert.id} alert={alert} slim={slim} />)}</ul>;
}
