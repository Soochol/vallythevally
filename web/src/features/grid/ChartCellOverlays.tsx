import { createPortal } from "react-dom";
import type { Venue } from "../../api/generated/Venue";
import type { CellStatus } from "../../chart/ChartController";
import { BeforeConnectCard } from "../status/BeforeConnectCard";
import type { BeforeConnect } from "../status/beforeConnect";
import { VenueFallbackBadge } from "../venue/VenuePicker";
import type { CellAction, CellErrorView, KeptBarsView, OlderErrorView } from "./cellError";
import { CellState } from "./CellState";
import { SavedBadge } from "./SavedBadge";
import type { ChartSource } from "../../api/savedSource";

export interface ChartOverlayClassNames {
  readonly keptBars: string;
  readonly olderError: string;
  readonly olderLoading: string;
  readonly historyEnd: string;
  readonly errorWrap: string;
}

export const DESKTOP_CHART_OVERLAY_CLASSES: ChartOverlayClassNames = {
  keptBars: "absolute inset-x-2 bottom-9 z-[15] flex items-center gap-2 rounded-m border border-warning bg-[color-mix(in_srgb,var(--warning)_10%,var(--surface))] px-3 py-1 text-s text-text shadow-dialog",
  olderError: "absolute left-2 top-1/2 z-[15] flex max-w-[min(44ch,calc(100%-96px))] -translate-y-1/2 flex-col items-start gap-2 rounded-m border border-warning bg-[color-mix(in_srgb,var(--warning)_10%,var(--surface))] px-3 py-2 text-s text-text shadow-dialog",
  olderLoading: "pointer-events-none absolute left-2 top-1/2 z-[15] rounded-m bg-surface px-3 py-2 text-s text-text-2 shadow-dialog",
  historyEnd: "pointer-events-none absolute left-2 top-1/2 z-[15] flex max-w-[min(44ch,calc(100%-96px))] -translate-y-1/2 flex-col items-start gap-1 rounded-m border border-line bg-surface px-2 py-1 text-s text-text-2",
  errorWrap: "absolute inset-0 z-[15] grid place-items-center bg-chart-bg p-6",
};

export interface ChartCellOverlaysProps {
  readonly venueAnchor: HTMLElement | null;
  readonly venue: Venue | null;
  readonly appVenue: Venue;
  readonly replaying: boolean;
  readonly sourceAnchor: HTMLElement | null;
  readonly source: ChartSource | null;
  readonly status: CellStatus;
  readonly showLoading: boolean;
  readonly keptBars: KeptBarsView | null;
  readonly olderError: OlderErrorView | null;
  readonly error: CellErrorView | null;
  readonly notice: BeforeConnect | null;
  readonly onReload: () => void;
  readonly onRetryOlder: () => void;
  readonly onSwitchToDaily: () => void;
  readonly onRunCellAction: (action: CellAction) => void;
  readonly replayGoCursor?: boolean;
  readonly onReplayGoCursor?: () => void;
  readonly replayGoCursorRightPx?: number;
  readonly classNames?: ChartOverlayClassNames;
}

export function ChartCellOverlays({
  venueAnchor,
  venue,
  appVenue,
  replaying,
  sourceAnchor,
  source,
  status,
  showLoading,
  keptBars,
  olderError,
  error,
  notice,
  onReload,
  onRetryOlder,
  onSwitchToDaily,
  onRunCellAction,
  replayGoCursor,
  onReplayGoCursor,
  replayGoCursorRightPx,
  classNames = DESKTOP_CHART_OVERLAY_CLASSES,
}: ChartCellOverlaysProps) {
  return (
    <>
      {replayGoCursor && onReplayGoCursor && (
        <button
          type="button"
          data-testid="tick-replay-go-cursor"
          data-chart-control=""
          style={replayGoCursorRightPx !== undefined ? { right: replayGoCursorRightPx } : undefined}
          onClick={onReplayGoCursor}
          className={`absolute top-2 z-[var(--z-chart-hud)] h-[var(--ctl-s)] rounded-s border border-line bg-overlay px-2 text-s text-text hover:bg-raised${replayGoCursorRightPx === undefined ? " right-16" : ""}`}
        >
          재생 시각으로
        </button>
      )}
      {venueAnchor && venue !== null && venue !== appVenue && createPortal(<VenueFallbackBadge replaying={replaying} />, venueAnchor)}
      {sourceAnchor && source !== null && createPortal(<SavedBadge source={source} />, sourceAnchor)}
      {showLoading && (
        <div
          role="status"
          aria-label="차트 불러오는 중"
          className="chart-loading-cover pointer-events-none absolute inset-0 z-[15] grid place-items-center"
        >
          <span className="chart-loading-label text-s text-text-3">차트 불러오는 중</span>
        </div>
      )}
      {keptBars && (
        <div role="alert" data-testid="cell-kept-bars" className={classNames.keptBars}>
          <p className="min-w-0 flex-1">{keptBars.text}</p>
          {keptBars.retry && (
            <button type="button" className="btn btn-sm flex-none" onClick={onReload}>
              다시 시도
            </button>
          )}
        </div>
      )}
      {olderError && (
        <div role="alert" className={classNames.olderError}>
          <p>{olderError.text}</p>
          {olderError.retry && (
            <button type="button" className="btn-primary" onClick={onRetryOlder}>
              다시 시도
            </button>
          )}
        </div>
      )}
      {status.kind === "ready" && status.olderLoading && (
        <div className={classNames.olderLoading} role="status">
          과거 봉을 불러오는 중입니다
        </div>
      )}
      {status.kind === "ready" && status.historyEnd !== null && (
        <div role="status" className={classNames.historyEnd}>
          <p>{status.historyEnd === "intradayYear" ? "분봉은 최근 1년까지 볼 수 있습니다" : "더 이전 봉이 없습니다"}</p>
          {status.historyEnd !== "longer" && (
            <button type="button" className="btn btn-sm pointer-events-auto" onClick={onSwitchToDaily}>
              일봉으로 보기
            </button>
          )}
        </div>
      )}
      {error && (
        <div className={classNames.errorWrap}>
          <CellState view={error} onAction={onRunCellAction} />
        </div>
      )}
      {notice && <BeforeConnectCard notice={notice} />}
    </>
  );
}
