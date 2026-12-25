import { useEffect } from "react";
import { markEtfRingsSeen, removeEtfRing, useEtfAlertsStore } from "../../stores/etfAlerts";
import { CloseIcon } from "../../ui/icons";
import { CompanyMark } from "../list/SymbolMark";
import { useSendSymbol } from "../pages/sendSymbol";
import { fundsText, RING_SUMMARY, ringDay } from "./etfAlertText";

export function EtfRings() {
  const rings = useEtfAlertsStore((s) => s.rings);
  const send = useSendSymbol();
  useEffect(() => () => markEtfRingsSeen(), []);
  if (rings.length === 0) return null;
  return (
    <section aria-label="ETF 알림">
      <h4>ETF 알림</h4>
      <ul>
        {rings.map((ring) => (
          <li key={ring.id} className="pa-row">
            <button type="button" className="pa-row-open" onClick={() => send({ code: ring.code, name: ring.name })}>
              <CompanyMark code={ring.code} name={ring.name} size="result" />
              <span className="pa-row-text">
                <b data-new={ring.seen ? undefined : ""}>{ring.name}</b>
                <small>{ringDay(ring.day)}, {fundsText(ring)} {RING_SUMMARY[ring.kind]}</small>
              </span>
            </button>
            <button type="button" className="icon-btn pa-row-remove" aria-label={`${ring.name} ${RING_SUMMARY[ring.kind]} 알림 지우기`} onClick={() => removeEtfRing(ring.id)}>
              <CloseIcon size={12} />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
