import { useEffect } from "react";
import { formatPrice } from "../../lib/format";
import { formatKstClock } from "../../lib/time";
import { silenceAlerts } from "../../stores/alertSound";
import { markIndicatorRingsSeen } from "../../stores/indicatorAlerts";
import { useCell } from "../../stores/layout";
import { markAlertsSeen } from "../../stores/priceAlerts";
import { useSelectionStore } from "../../stores/selection";
import { CloseIcon } from "../../ui/icons";
import { shouldHandleCommunityEscape } from "../community/communityEscape";
import { CompanyMark } from "../list/SymbolMark";
import { useCurrentPage } from "../page-rail/currentPage";
import { useSendSymbol } from "../pages/sendSymbol";
import { useDocumentVisible } from "../workspace/windowVisibility";
import { RUNG_TEXT } from "./alertText";
import { indicatorDetail } from "./indicatorAlertText";
import { clearRinging, type PriceRinging, type Ringing, useRingingStore } from "./ringing";
import "./priceAlerts.css";

const SHOWN_MS = 9_000;
const SPARK_WIDTH = 96;
const SPARK_HEIGHT = 30;
const SPARK_INSET = 4;

function Spark({ alert, trail }: PriceRinging) {
  const prices = trail.length > 1 ? trail : [alert.price, alert.ring.price];
  const low = Math.min(...prices, alert.price);
  const span = Math.max(...prices, alert.price) - low || 1;
  const yOf = (price: number) => SPARK_HEIGHT - SPARK_INSET - ((price - low) / span) * (SPARK_HEIGHT - SPARK_INSET * 2);
  const xOf = (index: number) => (index / (prices.length - 1)) * (SPARK_WIDTH - SPARK_INSET * 2);
  const line = prices.map((price, index) => `${index === 0 ? "M" : "L"}${xOf(index).toFixed(1)} ${yOf(price).toFixed(1)}`).join("");
  return (
    <svg className="pa-spark" viewBox={`0 0 ${SPARK_WIDTH} ${SPARK_HEIGHT}`} aria-hidden="true">
      <path className="pa-spark-level" d={`M0 ${yOf(alert.price).toFixed(1)}H${SPARK_WIDTH}`} />
      <path className="pa-spark-line" pathLength={1} d={line} />
      <circle className="pa-spark-dot" cx={xOf(prices.length - 1)} cy={yOf(prices.at(-1)!)} r={SPARK_INSET - 1} />
    </svg>
  );
}

function subjectOf(ringing: Ringing): { readonly id: string; readonly code: string; readonly name: string } {
  if (ringing.kind === "price") return ringing.alert;
  const { id, symbol, name } = ringing.ring;
  return { id, code: symbol, name };
}

function Text({ ringing, more }: { readonly ringing: Ringing; readonly more: number }) {
  if (ringing.kind === "indicator") {
    const { ring } = ringing;
    return (
      <div className="pa-isle-text">
        <strong>{ring.name} <span className="pa-isle-price">{ring.label}</span></strong>
        <span>{indicatorDetail(ring, more, formatKstClock(Math.floor(ring.atMs / 1_000)))}</span>
      </div>
    );
  }
  const { alert } = ringing;
  return (
    <div className="pa-isle-text">
      <strong>{alert.name} <span className="pa-isle-price">{formatPrice(alert.price, false)}원 {RUNG_TEXT[alert.side]}</span></strong>
      <span>{more > 0 ? `이어서 ${more}건 더 울림` : `현재가 ${formatPrice(alert.ring.price, false)}원, ${formatKstClock(Math.floor(alert.ring.atMs / 1_000))}`}</span>
    </div>
  );
}

export function AlertBanner() {
  const queue = useRingingStore((s) => s.queue);
  const visible = useDocumentVisible();
  const send = useSendSymbol();
  const onWorkspace = useCurrentPage() === "workspace";
  const shownCode = useCell(useSelectionStore((s) => s.activeCell)).symbol;
  const latest = queue.at(-1);

  useEffect(() => {
    if (latest === undefined || !visible) return;
    const timer = setTimeout(clearRinging, SHOWN_MS);
    return () => clearTimeout(timer);
  }, [latest, visible]);

  const open = latest !== undefined;
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (!shouldHandleCommunityEscape(event)) return;
      event.preventDefault();
      event.stopPropagation();
      silenceAlerts();
      clearRinging();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [open]);

  if (latest === undefined) return null;
  const { id, code, name } = subjectOf(latest);
  const more = queue.length - 1;
  const onChart = onWorkspace && shownCode === code;
  const confirm = () => {
    silenceAlerts();
    markAlertsSeen(new Set(queue.flatMap((ringing) => (ringing.kind === "price" ? [ringing.alert.id] : []))));
    markIndicatorRingsSeen(new Set(queue.flatMap((ringing) => (ringing.kind === "indicator" ? [ringing.ring.id] : []))));
    clearRinging();
    if (!onChart) send({ code, name });
  };
  return (
    <div className="pa-isle phone:hidden" data-testid={latest.kind === "price" ? "price-alert-banner" : "indicator-alert-banner"} data-side={latest.kind === "price" ? latest.alert.side : "indicator"}>
      <div key={id} role="alert" className="pa-isle-line">
        <CompanyMark code={code} name={name} size="result" />
        <Text ringing={latest} more={more} />
        {latest.kind === "price" && <Spark {...latest} />}
        <button type="button" className="btn-primary" data-opens-chart="" onClick={confirm}>{onChart ? "확인" : "차트 보기"}</button>
        <button type="button" className="icon-btn" aria-label="알림 닫기" onClick={() => { silenceAlerts(); clearRinging(); }}><CloseIcon /></button>
      </div>
    </div>
  );
}
