import { wallNow } from "../../api/serverClock";
import { formatKstClock } from "../../lib/time";
import { worstLateMinuteToday } from "../../persist/quoteLateToday";
import { reconnectsToday } from "../../persist/reconnectsToday";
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
import { SHOWN_LATE_SECS } from "../../feed/quoteLag";
import { usePublicQuoteLink } from "../account-menu/publicQuoteLink";
import { SettingsGroup } from "../system-settings/SettingsGroup";
import { useClipboardCopy } from "../ui/IpCopyChip";
import { useIpCheck } from "./useIpCheck";

const METER_TICKS = 32;

interface SeatUsage {
  readonly broker: "kiwoom" | "toss";
  readonly used: number;
  readonly total: number;
}

function useSeatUsage(): SeatUsage | null {
  const seats = useKeyPresenceStore((state) => state.seats);
  const keys = useKeyPresenceStore((state) => state.keys);
  const kiwoom = useKeyPresenceStore(kiwoomSeatReadyCount);
  const toss = useKeyPresenceStore(tossSeatReadyCount);
  const broker = kiwoom > 0 ? "kiwoom" : toss > 0 ? "toss" : null;
  if (broker === null) return null;
  const ids = new Set(keys.filter((key) => key.broker === broker).map((key) => key.id));
  const used = [...seats.values()].filter((keyId) => ids.has(keyId)).length;
  return { broker, used, total: broker === "kiwoom" ? seatTotal(kiwoom) : TOSS_SEAT_LIMIT };
}

function lateQuoteText(nowMs: number): string {
  const worst = worstLateMinuteToday(nowMs);
  return worst === null ? `${SHOWN_LATE_SECS}초 이상 늦은 적 없음` : `${formatKstClock(worst.minute * 60)} · 최대 ${worst.secs}초 늦음`;
}

function reconnectText(nowMs: number): string {
  const today = reconnectsToday(nowMs);
  return today === null ? "없음" : `${today.count}번 · 마지막 ${formatKstClock(Math.floor(today.lastAtMs / 1000))}`;
}

function KiwoomFeedToday() {
  useKeyPresenceStore((state) => state.sessions);
  const nowMs = wallNow();
  return (
    <dl className="sys-facts">
      <div>
        <dt>오늘 늦은 호가</dt>
        <dd data-testid="quote-late-today">{lateQuoteText(nowMs)}</dd>
      </div>
      <div>
        <dt>오늘 다시 연결</dt>
        <dd data-testid="reconnects-today">{reconnectText(nowMs)}</dd>
      </div>
    </dl>
  );
}

function SeatCard({ broker, used, total }: SeatUsage) {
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
        {broker === "kiwoom" && <KiwoomFeedToday />}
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
