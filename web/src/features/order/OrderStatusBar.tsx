import type { ReplayView } from "../book-replay/replay";
import { formatClock } from "../market-window/format";
import { ClosingBookNote, FeedStatusLine, hasFeedStatusAlert, type LadderFeedStatus, MarketStatusLine, MarketStatusSlot, ReplayStatusLine } from "../market-window/MarketStatusBar";
import type { OrderStatus, StatusTone } from "./statusText";
import { UNRESOLVED_BAND_TEXT } from "./unresolvedText";
import type { OrderDataProblem } from "./useOrderData";

interface Props {
  readonly status: OrderStatus | null;
  readonly queued: number;
  readonly blocked: boolean;
  readonly engineChecks?: boolean;
  readonly dataProblem?: OrderDataProblem | null;
  readonly feed?: LadderFeedStatus | null;
  readonly replay?: ReplayView | null;
  readonly closingNote?: string | null;
  readonly onUndo: (orderNo: string) => void;
  readonly onReconcile: () => void;
  readonly onDismiss: () => void;
}

export function OrderStatusBar({ status: reported, queued, blocked, engineChecks = false, dataProblem = null, feed = null, replay = null, closingNote = null, onUndo, onReconcile, onDismiss }: Props) {
  const status = engineChecks && !blocked && reported?.unknown === true ? null : reported;
  const unknown = blocked || status?.unknown === true;
  const shown = status !== null || queued > 0 || unknown;
  const tone: StatusTone = unknown ? "warn" : status?.tone ?? "info";
  const reportedText = engineChecks && status?.unknown === true ? null : status?.text ?? null;
  const text = reportedText ?? (unknown ? UNRESOLVED_BAND_TEXT : null);
  const feedAlert = hasFeedStatusAlert(feed, replay?.kind ?? "live");
  const problemText = dataProblem === null
    ? null
    : `${dataProblem.label}${dataProblem.staleSince !== null ? ` · ${formatClock(Math.floor(dataProblem.staleSince / 1000))} 기준` : ""}`;
  return (
    <MarketStatusSlot testId="order-status-slot">
      {shown ? (
        <MarketStatusLine testId="order-status" tone={tone} text={text}>
          {feedAlert && <span className="od-queue" data-testid="order-feed-warn">시세 연결 확인</span>}
          {replay !== null && <span className="od-replay-lock">주문 잠금</span>}
          {queued > 0 && <span className="od-queue" data-testid="order-queue">줄 서는 중 · {queued}건</span>}
          {status?.action && <button type="button" className="mw-status-button" data-testid="order-status-action" onClick={status.action.run}>{status.action.label}</button>}
          {status?.undoOrderNo && <button type="button" className="mw-status-button" onClick={() => onUndo(status.undoOrderNo!)}>되돌리기</button>}
          {unknown && !engineChecks && <button type="button" className="mw-status-button" onClick={onReconcile}>조회로 확인</button>}
          {status?.tone === "error" && !unknown && <button type="button" className="mw-status-button" onClick={onDismiss}>닫기</button>}
        </MarketStatusLine>
      ) : dataProblem !== null ? (
        <MarketStatusLine testId="order-status" tone={dataProblem.kind === "failed" ? "warn" : "info"} text={problemText}>
          {dataProblem.kind === "failed" && <button type="button" className="mw-status-button" onClick={dataProblem.retry}>다시 시도</button>}
        </MarketStatusLine>
      ) : feedAlert && feed !== null ? (
        <FeedStatusLine feed={feed} />
      ) : replay !== null ? (
        <ReplayStatusLine view={replay} trailing={<>{closingNote !== null && <ClosingBookNote text={closingNote} />}<span className="od-replay-lock">주문 잠금</span></>} />
      ) : closingNote !== null ? (
        <MarketStatusLine testId="closing-book" tone="info" text={closingNote} />
      ) : null}
    </MarketStatusSlot>
  );
}
