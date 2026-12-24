import { useKeyPresenceStore, kiwoomSeatReadyCount, tossSeatReadyCount } from "../../stores/keyPresence";
import {
  IP_CHECK_ACTION,
  IP_COPIED_TEXT,
  IP_COPY_ACTION,
  IP_PC_LABEL,
  IP_RECHECK_ACTION,
  IP_UNCHECKED_TEXT,
  seatTotal,
  TOSS_SEAT_LIMIT,
} from "../../vault-client/directFeedCopy";
import { usePublicQuoteLink } from "../account-menu/publicQuoteLink";
import { SettingsGroup } from "../system-settings/SettingsGroup";
import { useClipboardCopy } from "../ui/IpCopyChip";
import { useIpCheck } from "./useIpCheck";

const METER_TICKS = 32;

function useSeatUsage(): { used: number; total: number } | null {
  const seats = useKeyPresenceStore((state) => state.seats);
  const keys = useKeyPresenceStore((state) => state.keys);
  const kiwoom = useKeyPresenceStore(kiwoomSeatReadyCount);
  const toss = useKeyPresenceStore(tossSeatReadyCount);
  const broker = kiwoom > 0 ? "kiwoom" : toss > 0 ? "toss" : null;
  if (broker === null) return null;
  const ids = new Set(keys.filter((key) => key.broker === broker).map((key) => key.id));
  const used = [...seats.values()].filter((keyId) => ids.has(keyId)).length;
  return { used, total: broker === "kiwoom" ? seatTotal(kiwoom) : TOSS_SEAT_LIMIT };
}

function SeatCard({ used, total }: { used: number; total: number }) {
  const quote = usePublicQuoteLink();
  const filled = used === 0 ? 0 : Math.max(1, Math.round((used / total) * METER_TICKS));
  return (
    <section aria-label="실시간 시세">
      <SettingsGroup title="실시간 시세" meta={quote?.state === "connected" && <span className="bk-st" data-tone="ok"><i aria-hidden="true" /><span>연결됨</span></span>}>
        <p className="bk-seat-count">
          <b data-testid="seat-used">{used}</b>
          <span>/ {total}종목</span>
        </p>
        <div className="bk-meter" aria-hidden="true">
          {Array.from({ length: METER_TICKS }, (_, index) => (
            <i key={index} data-on={index < filled ? "" : undefined} />
          ))}
        </div>
        <p className="bk-note">차트·호가·체결 시세를 받는 자리입니다</p>
      </SettingsGroup>
    </section>
  );
}

function IpCard() {
  const { ip, error, checking, onCheck } = useIpCheck();
  const { copiedText, copy } = useClipboardCopy();
  return (
    <section aria-label={IP_PC_LABEL}>
      <SettingsGroup title={IP_PC_LABEL}>
        <p className={ip === null ? "bk-card-ip" : "bk-card-ip bk-mono"} data-off={ip === null ? "" : undefined} data-testid="ip-card-value">{ip ?? IP_UNCHECKED_TEXT}</p>
        {error !== null && <p role="alert" className="bk-ip-err">{error}</p>}
        <div className="bk-ip-acts bk-card-acts">
          {ip !== null && (
            <button type="button" className="btn" onClick={() => void copy(ip)}>
              {copiedText === ip ? IP_COPIED_TEXT : IP_COPY_ACTION}
            </button>
          )}
          <button type="button" className="btn" disabled={checking} onClick={onCheck}>
            {ip === null ? IP_CHECK_ACTION : IP_RECHECK_ACTION}
          </button>
        </div>
      </SettingsGroup>
    </section>
  );
}

export function DirectOverview({ showIp }: { showIp: boolean }) {
  const usage = useSeatUsage();
  if (usage === null && !showIp) return null;
  return (
    <>
      {usage !== null && <SeatCard {...usage} />}
      {showIp && <IpCard />}
    </>
  );
}
