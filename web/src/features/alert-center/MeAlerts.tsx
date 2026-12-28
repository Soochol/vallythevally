import { type ReactNode, useEffect, useMemo, useState } from "react";
import { useAlertCenterStore } from "../../stores/alertCenter";
import { isWaiting, usePriceAlertsStore } from "../../stores/priceAlerts";
import { useQuotesOf } from "../price-alerts/currentPrice";
import { useNearestFirst } from "./nearestFirst";
import { useReadAlerts } from "./readAlerts";
import { ReceivedList } from "./ReceivedList";
import { broadcastKey } from "./receivedAlerts";
import { useReceivedAlerts } from "./useReceivedAlerts";
import { WaitingList } from "./WaitingList";
import "./alertCenter.css";

const RECENT_ROWS = 4;
const NEAREST_ROWS = 2;

type Section = "received" | "waiting";

interface SectionProps {
  readonly title: string;
  readonly count: number;
  readonly folded: boolean;
  readonly full: boolean;
  readonly hidden: boolean;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
  onOpen(): void;
  onShrink(): void;
}

function AlertSection({ title, count, folded, full, hidden, actions, children, onOpen, onShrink }: SectionProps) {
  if (folded) {
    return (
      <button type="button" className="me-fold" aria-expanded={false} onClick={onOpen}>
        <span>{title} <span className="num">{count}</span></span>
        <span>펼치기</span>
      </button>
    );
  }
  return (
    <section aria-label={title} className="me-section">
      <div className="me-section-bar">
        <h3>{title}</h3>
        {actions}
        {full ? (
          <button type="button" className="me-text-btn" onClick={onShrink}>줄이기</button>
        ) : (
          hidden && <button type="button" className="me-text-btn num" onClick={onOpen}>{count}개 모두 보기</button>
        )}
      </div>
      <div className="me-section-rows" data-full={full ? "" : undefined}>{children}</div>
    </section>
  );
}

export function MeAlerts() {
  const alerts = usePriceAlertsStore((s) => s.alerts);
  const waiting = useNearestFirst(useMemo(() => alerts.filter(isWaiting), [alerts]));
  const received = useReceivedAlerts();
  const { readAll } = useReadAlerts();
  const expandedId = useAlertCenterStore((s) => s.expandedId);
  const [opened, setOpened] = useState<Section | null>(null);
  useQuotesOf(alerts.map((alert) => alert.code));

  const expandedAt = expandedId === null ? -1 : received.items.findIndex((item) => item.key === broadcastKey(expandedId));
  useEffect(() => {
    if (expandedAt >= RECENT_ROWS) setOpened("received");
  }, [expandedAt >= RECENT_ROWS]);

  const receivedHidden = received.items.length > RECENT_ROWS;
  const waitingHidden = waiting.length > NEAREST_ROWS;
  const full: Section | null = opened === "received" && receivedHidden ? "received" : opened === "waiting" && waitingHidden ? "waiting" : null;
  const hasReceived = received.items.length > 0 || received.inboxPending || received.inboxFailed;

  if (!hasReceived && waiting.length === 0) {
    return (
      <div className="me-none">
        <p>받은 알림이 없습니다</p>
        <small>차트 가격축 옆 +를 눌러 가격 알림을 겁니다</small>
      </div>
    );
  }

  const shrink = () => setOpened(null);
  return (
    <>
      {hasReceived && (
        <AlertSection
          title="받은 알림"
          count={received.items.length}
          folded={full === "waiting"}
          full={full === "received"}
          hidden={receivedHidden}
          actions={received.items.some((item) => item.unseen) && <button type="button" className="me-text-btn" onClick={readAll}>모두 읽음</button>}
          onOpen={() => setOpened(receivedHidden ? "received" : null)}
          onShrink={shrink}
        >
          <ReceivedList {...received} items={full === "received" ? received.items : received.items.slice(0, RECENT_ROWS)} />
        </AlertSection>
      )}
      {waiting.length > 0 && (
        <AlertSection
          title="걸어 둔 가격"
          count={waiting.length}
          folded={full === "received"}
          full={full === "waiting"}
          hidden={waitingHidden}
          onOpen={() => setOpened(waitingHidden ? "waiting" : null)}
          onShrink={shrink}
        >
          <WaitingList alerts={full === "waiting" ? waiting : waiting.slice(0, NEAREST_ROWS)} slim={full === "waiting"} />
        </AlertSection>
      )}
    </>
  );
}
