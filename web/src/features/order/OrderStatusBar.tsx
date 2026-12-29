import type { ReplayView } from "../book-replay/replay";
import { formatClock } from "../market-window/format";
import type { ShownRejection } from "../../feed/shownRejection";
import { FeedRejectionLine, MarketStatusLine, MarketStatusSlot, QuoteLateLine, ReplayOrClosingLine } from "../market-window/MarketStatusBar";
import type { OrderStatus, StatusTone } from "./statusText";
import { UNRESOLVED_BAND_TEXT } from "./unresolvedText";
import type { OrderDataProblem } from "./useOrderData";

export interface OrderStatusBarProps {
  readonly status: OrderStatus | null;
  readonly queued: number;
  readonly blocked: boolean;
  readonly engineChecks?: boolean;
  readonly dataProblem?: OrderDataProblem | null;
  readonly rejection?: ShownRejection | null;
  readonly lateSecs?: number | null;
  readonly replay?: ReplayView | null;
  readonly closingNote?: string | null;
  readonly onUndo: (orderNo: string) => void;
  readonly onReconcile: () => void;
  readonly onDismiss: () => void;
}

export function OrderStatusBar({ status: reported, queued, blocked, engineChecks = false, dataProblem = null, rejection = null, lateSecs = null, replay = null, closingNote = null, onUndo, onReconcile, onDismiss }: OrderStatusBarProps) {
  const status = engineChecks && !blocked && reported?.unknown === true ? null : reported;
  const unknown = blocked || status?.unknown === true;
  const shown = status !== null || queued > 0 || unknown;
  const tone: StatusTone = unknown ? "warn" : status?.tone ?? "info";
  const reportedText = engineChecks && status?.unknown === true ? null : status?.text ?? null;
  const text = reportedText ?? (unknown ? UNRESOLVED_BAND_TEXT : null);
  const problemText = dataProblem === null
    ? null
    : `${dataProblem.label}${dataProblem.staleSince !== null ? ` · ${formatClock(Math.floor(dataProblem.staleSince / 1000))} 기준` : ""}`;
  return (
    <MarketStatusSlot testId="order-status-slot">
      {shown ? (
        <MarketStatusLine testId="order-status" tone={tone} text={text} isPrivate>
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
      ) : rejection !== null && (replay?.kind ?? "live") === "live" ? (
        <FeedRejectionLine rejection={rejection} />
      ) : lateSecs !== null && (replay?.kind ?? "live") === "live" ? (
        <QuoteLateLine secs={lateSecs} />
      ) : (
        <ReplayOrClosingLine replay={replay} showTime={false} closingNote={closingNote} />
      )}
    </MarketStatusSlot>
  );
}
