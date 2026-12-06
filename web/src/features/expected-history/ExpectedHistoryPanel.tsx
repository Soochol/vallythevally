import { useEffect } from "react";
import { direction as toneOf, formatPercent, formatPrice, formatVolume } from "../../lib/format";
import { densitySpec } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { readDensityCssPx } from "../../styles/cssDensity";
import { ChevronIcon, CloseIcon } from "../icons";
import type { DockPlacement } from "./emptyRowDock";
import { ExpectedChart } from "./ExpectedChart";
import {
  type ActiveExpectedSession,
  latestExpectedOf,
  partialCoverageLabel,
  resolveExpectedTimer,
  trapAlertLabel,
} from "./model";

const PANEL_BORDER_H = 1;
const MINI_CARD_W = 248;
const MINI_CHART_H = 56;

interface ExpectedHistoryPanelBaseProps {
  readonly session: ActiveExpectedSession;
  readonly previousClose: number | null;
  readonly onClose: () => void;
}

type ExpectedHistoryPanelProps = ExpectedHistoryPanelBaseProps &
  (
    | {
        readonly mode: "docked";
        readonly dock: DockPlacement;
        readonly sparkTestId?: string;
        readonly showTrapInPanel?: boolean;
      }
    | {
        readonly mode: "mini";
        readonly ended?: false;
      }
    | {
        readonly mode: "mini";
        readonly ended: true;
        readonly outcomePrice: number | null;
      }
  );

export function ExpectedHistoryPanel(props: ExpectedHistoryPanelProps) {
  const { mode, session, previousClose, onClose } = props;
  const dock = mode === "docked" ? props.dock : undefined;
  const sparkTestId = mode === "docked" ? props.sparkTestId : undefined;
  const showTrapInPanel = mode === "docked" ? (props.showTrapInPanel ?? false) : false;
  const ended = mode === "mini" && props.ended === true;
  const outcomePrice = mode === "mini" && props.ended === true ? props.outcomePrice : null;

  const { latest, rate } = latestExpectedOf(session, previousClose);
  const timer = resolveExpectedTimer(session);
  const coverageLabel = partialCoverageLabel(session);
  const density = useDensity();
  const spec = densitySpec(density);
  const panelTopH = Math.max(
    readDensityCssPx("--win-colhead-h", spec.winColheadPx),
    readDensityCssPx("--ctrl-xs", spec.step >= 4 ? 28 : 24) + 2,
  );
  const panelFootH = readDensityCssPx("--win-chip-h", spec.winChipPx) + 2;
  const showDetails = mode === "docked" ? (dock?.showDetails ?? false) : false;
  const chartW = mode === "docked" ? (dock?.widthPx ?? 260) : MINI_CARD_W;
  const chartH =
    mode === "docked"
      ? Math.max(36, (dock?.heightPx ?? 96) - PANEL_BORDER_H - panelTopH - (showDetails ? panelFootH : 0))
      : MINI_CHART_H;
  const trapText =
    showTrapInPanel && !ended && session.kind === "vi" && session.trapAlert !== null
      ? trapAlertLabel(session.direction, session.trapAlert)
      : null;

  useEffect(() => {
    if (mode !== "mini") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [mode, onClose]);

  const panelStyle =
    mode === "docked" && dock !== undefined
      ? {
          top: `${dock.topPx}px`,
          left: `${dock.leftPx}px`,
          width: `${dock.widthPx}px`,
          height: `${dock.heightPx}px`,
        }
      : undefined;

  const outcomeDiff =
    ended && outcomePrice !== null && latest !== null ? outcomePrice - latest.price : null;
  const outcomeTone =
    outcomePrice !== null && previousClose !== null && previousClose > 0
      ? toneOf(outcomePrice - previousClose)
      : "flat";

  return (
    <div
      className="xh-panel"
      role="region"
      aria-label="예상체결 추이"
      aria-live="off"
      data-testid={mode === "mini" ? "order-expected-popover" : "expected-history-panel"}
      data-mode={mode}
      data-position={mode === "docked" ? dock?.position : undefined}
      data-kind={session.kind}
      data-tone={ended ? "ended" : session.tone}
      data-ended={ended ? "" : undefined}
      style={panelStyle}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <div className="xh-panel-top">
        <div className="xh-panel-lead">
          {mode === "mini" ? (
            ended ? (
              <>
                <span className="ui-badge od-xbar-badge" data-tone="neutral">
                  종료
                </span>
                <span className="xh-title">{session.fullLabel}</span>
              </>
            ) : (
              <>
                <span className="ui-badge od-xbar-badge" data-tone={session.tone}>
                  {session.fullLabel}
                </span>
                <span
                  className="od-xbar-timer"
                  data-late={timer.late ? "" : undefined}
                  data-overtime={timer.overtime ? "" : undefined}
                  title={timer.fullText}
                >
                  {timer.shortText}
                </span>
              </>
            )
          ) : (
            <>
              <span className="xh-title">예상체결 추이</span>
              {trapText !== null && (
                <span className="od-xbar-trap" data-testid="order-vi-trap" role="alert">
                  {trapText}
                </span>
              )}
              {session.kind === "vi" && session.triggerPrice !== null && chartW >= 280 && (
                <span className="xh-meta">발동 {formatPrice(session.triggerPrice, false)}</span>
              )}
              {!showDetails && latest !== null && (
                <span className="xh-inline-qty">{formatVolume(latest.qty)}주</span>
              )}
              <span className="xh-count" data-testid={showDetails ? undefined : "expected-coverage"}>
                {!showDetails && coverageLabel !== null ? coverageLabel : `${session.expectedSeries.length}점`}
              </span>
            </>
          )}
        </div>
        <button
          type="button"
          className="xh-icon-btn"
          data-testid={mode === "mini" ? "expected-mini-close" : "expected-panel-collapse"}
          aria-label={mode === "mini" ? "예상체결 미니 카드 닫기" : "예상체결 패널 접기"}
          title={mode === "mini" ? "닫기" : "이 세션 동안 접기"}
          onClick={onClose}
        >
          {mode === "mini" ? <CloseIcon size={12} /> : <ChevronIcon size={12} />}
        </button>
      </div>

      {mode === "mini" && (
        <div className="xh-panel-sub">
          {!ended && session.kind === "vi" && session.triggerPrice !== null && (
            <span className="xh-meta">발동 {formatPrice(session.triggerPrice, false)}</span>
          )}
          <span className="xh-count" data-testid="expected-coverage">
            {coverageLabel ?? `${session.expectedSeries.length}점`}
          </span>
        </div>
      )}

      <div className="xh-panel-body">
        <ExpectedChart
          session={session}
          previousClose={previousClose}
          widthPx={chartW}
          heightPx={chartH}
          showAxis={showDetails}
          ended={ended}
          outcomePrice={outcomePrice}
          testId={sparkTestId}
        />
      </div>

      {showDetails && (
        <div className="xh-panel-foot">
          <span>
            {latest !== null ? (
              <>
                예상체결량 <b>{formatVolume(latest.qty)}</b>주
              </>
            ) : (
              "예상체결 대기"
            )}
          </span>
          {latest !== null && rate !== null && (
            <span className="xh-foot-rate" data-tone={toneOf(rate)}>
              {formatPrice(latest.price, false)} ({formatPercent(rate)})
            </span>
          )}
          <span className="xh-foot-cov" data-testid="expected-coverage">
            {coverageLabel ?? `${session.expectedSeries.length}점`}
          </span>
        </div>
      )}

      {mode === "mini" && ended && (
        <div className="xh-panel-foot">
          {outcomePrice !== null ? (
            <>
              <span>
                {session.outcomeLabel}{" "}
                <b className="xh-mini-price" data-tone={outcomeTone}>
                  {formatPrice(outcomePrice, false)}
                </b>
              </span>
              {outcomeDiff !== null && (
                <span className="xh-foot-cov" data-tone={toneOf(outcomeDiff)}>
                  예상 대비 {outcomeDiff > 0 ? "+" : ""}
                  {formatPrice(outcomeDiff, false)}
                </span>
              )}
            </>
          ) : latest !== null ? (
            <span>
              최종 예상 <b>{formatPrice(latest.price, false)}</b>
            </span>
          ) : null}
        </div>
      )}

      {mode === "mini" && !ended && latest !== null && (
        <div className="xh-panel-foot">
          <b className="xh-mini-price" data-tone={rate === null ? "flat" : toneOf(rate)}>
            {formatPrice(latest.price, false)}
          </b>
          {rate !== null && (
            <span className="xh-foot-rate" data-tone={toneOf(rate)}>
              {formatPercent(rate)}
            </span>
          )}
          <span className="xh-foot-cov">예상체결량 {formatVolume(latest.qty)}주</span>
        </div>
      )}
    </div>
  );
}
