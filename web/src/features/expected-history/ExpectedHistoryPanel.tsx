import { useEffect, useRef, useState } from "react";
import { direction as toneOf, formatPercent, formatPrice, formatShares, formatVolume } from "../../lib/format";
import { densitySpec } from "../../persist/density";
import { useDensity } from "../../stores/ui";
import { readDensityCssPx } from "../../styles/cssDensity";
import { ChevronIcon } from "../../ui/icons";
import { PopoverFrame } from "../overlay/PopoverFrame";
import type { DockPlacement } from "./emptyRowDock";
import { ExpectedChart } from "./ExpectedChart";
import {
  type ActiveExpectedSession,
  expectedAxisLabels,
  latestExpectedOf,
  partialCoverageLabel,
  resolveExpectedTimer,
  trapAlertLabel,
} from "./model";

const PANEL_BORDER_H = 1;
const MIN_CHART_H = 16;
const MINI_CARD_W = 248;
const MINI_CHART_H = 56;

function DockedExpectedBody({
  session,
  previousClose,
  dock,
  showDetails,
  sparkTestId,
}: {
  readonly session: ActiveExpectedSession;
  readonly previousClose: number | null;
  readonly dock: DockPlacement;
  readonly showDetails: boolean;
  readonly sparkTestId?: string;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<{ readonly width: number; readonly height: number } | null>(null);
  const density = useDensity();
  const spec = densitySpec(density);

  useEffect(() => {
    const node = bodyRef.current;
    if (!node) return;
    const sync = () => {
      const width = Math.round(node.clientWidth);
      const height = Math.round(node.clientHeight);
      if (width <= 0 || height <= 0) return;
      setMeasured((prev) => (prev && prev.width === width && prev.height === height ? prev : { width, height }));
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => observer.disconnect();
  }, [density, dock.widthPx, dock.heightPx, showDetails]);

  const panelTopH = Math.max(
    readDensityCssPx("--win-colhead-h", spec.winColheadPx),
    readDensityCssPx("--ctl-s", 24) + 2,
  );
  const panelFootH = readDensityCssPx("--win-chip-h", spec.winChipPx) + 2;
  const fallbackH = Math.max(MIN_CHART_H, dock.heightPx - PANEL_BORDER_H - panelTopH - (showDetails ? panelFootH : 0));
  const chartW = measured?.width ?? dock.widthPx;
  const chartH = measured ? Math.max(MIN_CHART_H, measured.height) : fallbackH;

  return (
    <div ref={bodyRef} className="xh-panel-body">
      <ExpectedChart
        session={session}
        previousClose={previousClose}
        widthPx={chartW}
        heightPx={chartH}
        showAxis={showDetails}
        ended={false}
        outcomePrice={null}
        testId={sparkTestId}
      />
    </div>
  );
}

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
  if (props.mode === "docked") {
    return <DockedPanel session={props.session} previousClose={props.previousClose} dock={props.dock} sparkTestId={props.sparkTestId} showTrapInPanel={props.showTrapInPanel ?? false} onClose={props.onClose} />;
  }
  return props.ended === true
    ? <MiniPanel session={props.session} previousClose={props.previousClose} onClose={props.onClose} ended outcomePrice={props.outcomePrice} />
    : <MiniPanel session={props.session} previousClose={props.previousClose} onClose={props.onClose} />;
}

function DockedPanel({
  session,
  previousClose,
  dock,
  sparkTestId,
  showTrapInPanel,
  onClose,
}: ExpectedHistoryPanelBaseProps & {
  readonly dock: DockPlacement;
  readonly sparkTestId?: string;
  readonly showTrapInPanel: boolean;
}) {
  const { latest, rate } = latestExpectedOf(session, previousClose);
  const coverageLabel = partialCoverageLabel(session);
  const timer = resolveExpectedTimer(session);
  const showDetails = dock.showDetails;
  const trapText =
    showTrapInPanel && session.kind === "vi" && session.trapAlert !== null
      ? trapAlertLabel(session.direction, session.trapAlert)
      : null;
  const panelStyle = {
    top: `${dock.topPx}px`,
    left: `${dock.leftPx}px`,
    width: `${dock.widthPx}px`,
    height: `${dock.heightPx}px`,
  };

  return (
    <div
      className="xh-panel"
      role="region"
      aria-label="예상체결 추이"
      aria-live="off"
      data-testid="expected-history-panel"
      data-mode="docked"
      data-position={dock.position}
      data-kind={session.kind}
      data-tone={session.tone}
      style={panelStyle}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <div className="xh-panel-top">
        <div className="xh-panel-lead">
          <span className="xh-title">예상체결 추이</span>
          {trapText !== null && (
            <span className="od-xbar-trap" data-testid="order-vi-trap" role="alert">
              {trapText}
            </span>
          )}
          {session.kind === "vi" && session.triggerPrice !== null && dock.widthPx >= 280 && (
            <span className="xh-meta">발동 {formatPrice(session.triggerPrice, false)}</span>
          )}
          {!showDetails && latest !== null && (
            <span className="xh-inline-qty">{formatVolume(latest.qty)}주</span>
          )}
          {showDetails ? (
            <span
              className="xh-count od-xbar-timer"
              data-late={timer.late ? "" : undefined}
              data-overtime={timer.overtime ? "" : undefined}
              title={timer.fullText}
            >
              {timer.overtime ? timer.shortText : `${timer.shortText} 남음`}
            </span>
          ) : (
            <span className="xh-count" data-testid="expected-coverage">
              {coverageLabel !== null ? coverageLabel : `${session.expectedSeries.length}점`}
            </span>
          )}
        </div>
        <button
          type="button"
          className="xh-icon-btn"
          data-testid="expected-panel-collapse"
          aria-label="예상체결 패널 접기"
          title="이 세션 동안 접기"
          onClick={onClose}
        >
          <ChevronIcon size={12} />
        </button>
      </div>

      <DockedExpectedBody
        session={session}
        previousClose={previousClose}
        dock={dock}
        showDetails={showDetails}
        sparkTestId={sparkTestId}
      />

      {showDetails && (
        <div className="xh-panel-foot">
          {latest !== null ? (
            <span className="xh-foot-price" data-tone={rate === null ? "flat" : toneOf(rate)}>
              <b>{formatPrice(latest.price, false)}</b>
              {rate !== null && <span className="xh-foot-rate">{formatPercent(rate)}</span>}
            </span>
          ) : (
            <span>예상체결 대기</span>
          )}
          <span className="xh-foot-cov" data-testid="expected-coverage">
            {coverageLabel ?? `${session.expectedSeries.length}점`}
          </span>
          {latest !== null && <span className="xh-foot-qty">{formatVolume(latest.qty)}주</span>}
        </div>
      )}
    </div>
  );
}

function MiniPanel(props: ExpectedHistoryPanelBaseProps & ({ readonly ended?: false } | { readonly ended: true; readonly outcomePrice: number | null })) {
  const { session, previousClose, onClose } = props;
  const ended = props.ended === true;
  const outcomePrice = props.ended === true ? props.outcomePrice : null;
  const { latest, rate } = latestExpectedOf(session, previousClose);
  const timer = resolveExpectedTimer(session);
  const coverageLabel = partialCoverageLabel(session);
  const axis = expectedAxisLabels(session);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const outcomeDiff = ended && outcomePrice !== null && latest !== null ? outcomePrice - latest.price : null;
  const outcomeTone =
    outcomePrice !== null && previousClose !== null && previousClose > 0
      ? toneOf(outcomePrice - previousClose)
      : "flat";

  const head = ended
    ? {
        title: <span className="xh-title">{session.fullLabel}</span>,
        aside: <span className="ui-badge od-xbar-badge" data-tone="neutral">종료</span>,
      }
    : {
        title: <span className="xh-title">예상체결 추이</span>,
        aside: (
          <span
            className="od-xbar-timer"
            data-late={timer.late ? "" : undefined}
            data-overtime={timer.overtime ? "" : undefined}
            title={timer.fullText}
          >
            {timer.overtime ? timer.shortText : `${timer.shortText} 남음`}
          </span>
        ),
      };

  return (
    <div
      className="xh-panel"
      role="region"
      aria-label="예상체결 추이"
      aria-live="off"
      data-testid="order-expected-popover"
      data-mode="mini"
      data-kind={session.kind}
      data-tone={ended ? "ended" : session.tone}
      data-ended={ended ? "" : undefined}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <PopoverFrame head={{ ...head, onClose, closeLabel: "예상체결 미니 카드 닫기", closeTestId: "expected-mini-close" }}>
        {ended ? (
          outcomePrice !== null ? (
            <div className="xh-mini-now">
              <span>
                {session.outcomeLabel}{" "}
                <b className="xh-mini-price" data-tone={outcomeTone}>
                  {formatPrice(outcomePrice, false)}
                </b>
              </span>
              {outcomeDiff !== null && (
                <span className="xh-mini-qty" data-tone={toneOf(outcomeDiff)}>
                  예상 대비 {outcomeDiff > 0 ? "+" : ""}
                  {formatPrice(outcomeDiff, false)}
                </span>
              )}
            </div>
          ) : latest !== null ? (
            <div className="xh-mini-now">
              <span>
                최종 예상 <b className="xh-mini-price">{formatPrice(latest.price, false)}</b>
              </span>
            </div>
          ) : null
        ) : (
          latest !== null && (
            <div className="xh-mini-now">
              <span>
                <b className="xh-mini-price" data-tone={rate === null ? "flat" : toneOf(rate)}>
                  {formatPrice(latest.price, false)}
                </b>
                {rate !== null && (
                  <span className="xh-foot-rate" data-tone={toneOf(rate)}>
                    {formatPercent(rate)}
                  </span>
                )}
              </span>
              <span className="xh-mini-qty">{formatShares(latest.qty)}</span>
            </div>
          )
        )}
        <div className="xh-panel-body">
          <ExpectedChart
            session={session}
            previousClose={previousClose}
            widthPx={MINI_CARD_W}
            heightPx={MINI_CHART_H}
            showAxis={false}
            ended={ended}
            outcomePrice={outcomePrice}
          />
        </div>
        {axis.start !== "" && (
          <div className="xh-mini-axis" data-testid="expected-mini-axis">
            <span>{axis.start}</span>
            {previousClose !== null && previousClose > 0 && <span className="xh-mini-axis-ref">점선 전일 종가 {formatPrice(previousClose, false)}</span>}
            <span>{axis.end}</span>
          </div>
        )}
        <div className="xh-panel-sub">
          {!ended && <span className="ui-badge od-xbar-badge" data-tone={session.tone}>{session.fullLabel}</span>}
          {!ended && session.kind === "vi" && session.triggerPrice !== null && (
            <span className="xh-meta">발동 {formatPrice(session.triggerPrice, false)}</span>
          )}
          <span className="xh-count" data-testid="expected-coverage">
            {coverageLabel ?? `${session.expectedSeries.length}점`}
          </span>
        </div>
      </PopoverFrame>
    </div>
  );
}
