import { useEffect } from "react";
import { formatPercent, formatPrice } from "../../lib/format";
import { rateFromLast } from "../../chart/priceLink";
import { formatKstClock } from "../../lib/time";
import { silenceAlerts } from "../../stores/alertSound";
import { isRung, isUnseen, isWaiting, markAlertsSeen, movePriceAlert, type PriceAlert, removePriceAlert, type RungAlert, usePriceAlertsStore } from "../../stores/priceAlerts";
import { useSelectionStore } from "../../stores/selection";
import { useUiStore } from "../../stores/ui";
import { CloseIcon } from "../../ui/icons";
import { CompanyMark } from "../list/SymbolMark";
import { useSendSymbol } from "../pages/sendSymbol";
import { Switch } from "../ui/Switch";
import { RUNG_TEXT, WAITING_TEXT } from "./alertText";
import { setBrowserNotice, useBrowserNoticeStore } from "./browserNotice";
import { useCurrentPrice, useQuotesOf } from "./currentPrice";
import { EtfRings } from "./EtfRings";
import { clearRinging } from "./ringing";
import "./priceAlerts.css";

const NOTICE_REFUSED = {
  blocked: "브라우저가 이 사이트의 알림을 막아 두었습니다. 주소창 왼쪽 사이트 설정에서 알림을 허용해 주세요",
  unsupported: "이 브라우저는 알림을 지원하지 않습니다",
} as const;

function useOpenChart() {
  const send = useSendSymbol();
  return ({ code, name }: PriceAlert) => send({ code, name });
}

function AlertName({ alert, detail }: { readonly alert: PriceAlert; readonly detail: string }) {
  const open = useOpenChart();
  return (
    <button type="button" className="pa-row-open" onClick={() => open(alert)}>
      <CompanyMark code={alert.code} name={alert.name} size="result" />
      <span className="pa-row-text">
        <b data-new={isUnseen(alert) ? "" : undefined}>{alert.name}</b>
        <small>{detail}</small>
      </span>
    </button>
  );
}

function RemoveButton({ alert }: { readonly alert: PriceAlert }) {
  return (
    <button type="button" className="icon-btn pa-row-remove" aria-label={`${alert.name} ${formatPrice(alert.price, false)}원 알림 지우기`} onClick={() => removePriceAlert(alert.id)}>
      <CloseIcon size={12} />
    </button>
  );
}

function RungRow({ alert }: { readonly alert: RungAlert }) {
  const last = useCurrentPrice(alert.code);
  return (
    <li className="pa-row">
      <AlertName alert={alert} detail={`${formatPrice(alert.price, false)}원 ${RUNG_TEXT[alert.side]}, ${formatKstClock(Math.floor(alert.ring.atMs / 1_000))}`} />
      <button type="button" className="btn btn-sm" disabled={last === null || last === alert.price} onClick={() => { if (last !== null) movePriceAlert(alert.id, alert.price, last); }}>다시 걸기</button>
      <RemoveButton alert={alert} />
    </li>
  );
}

function WaitingRow({ alert }: { readonly alert: PriceAlert }) {
  const last = useCurrentPrice(alert.code);
  const rate = rateFromLast(alert.price, last);
  return (
    <li className="pa-row">
      <AlertName alert={alert} detail={`${formatPrice(alert.price, false)}원 ${WAITING_TEXT[alert.side]}`} />
      {rate !== null && <span className="pa-row-gap num">{formatPercent(rate)} 남음</span>}
      <RemoveButton alert={alert} />
    </li>
  );
}

function AlertSwitches() {
  const soundOn = useUiStore((s) => s.prefs.sounds.priceAlert);
  const setSounds = useUiStore((s) => s.setSounds);
  const noticeOn = useBrowserNoticeStore((s) => s.on);
  const openSettings = useSelectionStore((s) => s.openSystemSettings);
  const showToast = useSelectionStore((s) => s.showToast);
  const changeNotice = async (on: boolean) => {
    const answer = await setBrowserNotice(on);
    if (answer !== "changed") showToast(NOTICE_REFUSED[answer]);
  };
  return (
    <div className="pa-switches">
      <Switch label="소리" checked={soundOn} onChange={(priceAlert) => setSounds((sounds) => ({ ...sounds, priceAlert }))} />
      <Switch label="다른 탭을 볼 때 브라우저 알림" checked={noticeOn} onChange={(on) => void changeNotice(on)} />
      <button type="button" className="btn-ghost btn-sm pa-sound-link" onClick={() => openSettings({ at: "menu", menu: "sounds" })}>소리 바꾸기</button>
    </div>
  );
}

export function PriceAlertsTab() {
  const alerts = usePriceAlertsStore((s) => s.alerts);
  useQuotesOf(alerts.map((alert) => alert.code));
  const rung = alerts.filter(isRung).sort((a, b) => b.ring.atMs - a.ring.atMs);
  const waiting = alerts.filter(isWaiting);
  useEffect(() => {
    silenceAlerts();
    clearRinging();
    return () => markAlertsSeen();
  }, []);
  return (
    <div className="pa-panel">
      <div className="pa-list">
        <EtfRings />
        {rung.length > 0 && (
          <section aria-label="울린 알림">
            <h4>울린 알림</h4>
            <ul>{rung.map((alert) => <RungRow key={alert.id} alert={alert} />)}</ul>
          </section>
        )}
        <section aria-label="기다리는 알림">
          <h4>기다리는 알림</h4>
          {waiting.length > 0 ? <ul>{waiting.map((alert) => <WaitingRow key={alert.id} alert={alert} />)}</ul> : <p className="pa-empty">차트 가격축 옆 +를 눌러 알림을 겁니다</p>}
        </section>
      </div>
      <AlertSwitches />
    </div>
  );
}
