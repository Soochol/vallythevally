import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { direction as toneOf, formatPercent, formatPrice, formatVolume } from "../../lib/format";
import type { DockPlacement } from "./emptyRowDock";
import { ExpectedChart } from "./ExpectedChart";
import { type ActiveExpectedSession, latestExpectedOf, partialCoverageLabel } from "./model";

const NOW_ROW_PX = 46;
const COMPACT_NOW_ROW_PX = 28;
const FLOATING_PANEL_WIDTH_PX = 280;
const FLOATING_PANEL_HEIGHT_PX = 140;

interface PanelSize {
  readonly width: number;
  readonly height: number;
}

function ChartBody({
  session,
  previousClose,
  unmeasuredSize,
  ended = false,
  outcomePrice = null,
}: {
  readonly session: ActiveExpectedSession;
  readonly previousClose: number | null;
  readonly unmeasuredSize: PanelSize;
  readonly ended?: boolean;
  readonly outcomePrice?: number | null;
}) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const [measured, setMeasured] = useState<PanelSize | null>(null);

  useLayoutEffect(() => {
    const node = bodyRef.current;
    if (node === null) return;
    const measure = () => {
      const width = node.clientWidth;
      const height = node.clientHeight;
      if (width <= 0 || height <= 0) return;
      setMeasured((before) => (before?.width === width && before.height === height ? before : { width, height }));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const { width, height } = measured ?? unmeasuredSize;
  return (
    <div ref={bodyRef} className="xh-panel-body">
      <ExpectedChart
        session={session}
        previousClose={previousClose}
        widthPx={width}
        heightPx={height}
        ended={ended}
        outcomePrice={outcomePrice}
        testId={session.kind === "vi" ? "order-vi-sparkline" : "order-auction-sparkline"}
      />
    </div>
  );
}

function NowRow({ compact, children, testId }: { readonly compact: boolean; readonly children: ReactNode; readonly testId?: string }) {
  return (
    <div className="xh-now" data-compact={compact ? "" : undefined} data-testid={testId} style={{ height: compact ? COMPACT_NOW_ROW_PX : NOW_ROW_PX }}>
      {children}
    </div>
  );
}

function LatestExpectedRow({
  session,
  previousClose,
  compact,
}: {
  readonly session: ActiveExpectedSession;
  readonly previousClose: number | null;
  readonly compact: boolean;
}) {
  const { latest, rate } = latestExpectedOf(session, previousClose);
  if (latest === null) return null;
  const tone = rate === null ? "flat" : toneOf(rate);
  const coverage = partialCoverageLabel(session);
  return (
    <NowRow compact={compact} testId={session.kind === "vi" ? "order-vi-expected-latest" : "order-auction-expected-latest"}>
      <b data-tone={tone}>{formatPrice(latest.price, false)}</b>
      {rate !== null && <span className="xh-now-rate" data-tone={tone}>{formatPercent(rate)}</span>}
      {coverage !== null && <span className="xh-now-note" data-testid="expected-coverage">{coverage}</span>}
      <small>{formatVolume(latest.qty)}주</small>
    </NowRow>
  );
}

function OutcomeRow({
  session,
  previousClose,
  outcomePrice,
}: {
  readonly session: ActiveExpectedSession;
  readonly previousClose: number | null;
  readonly outcomePrice: number | null;
}) {
  const { latest } = latestExpectedOf(session, previousClose);
  if (outcomePrice === null) {
    return latest === null ? null : (
      <NowRow compact={false}>
        <span className="xh-now-note">최종 예상</span>
        <b>{formatPrice(latest.price, false)}</b>
      </NowRow>
    );
  }
  const difference = latest === null ? null : outcomePrice - latest.price;
  const tone = previousClose !== null && previousClose > 0 ? toneOf(outcomePrice - previousClose) : "flat";
  return (
    <NowRow compact={false}>
      <span className="xh-now-note">{session.outcomeLabel}</span>
      <b data-tone={tone}>{formatPrice(outcomePrice, false)}</b>
      {difference !== null && (
        <small data-tone={toneOf(difference)}>
          예상 대비 {difference > 0 ? "+" : ""}
          {formatPrice(difference, false)}
        </small>
      )}
    </NowRow>
  );
}

interface PanelProps {
  readonly session: ActiveExpectedSession;
  readonly previousClose: number | null;
}

export function DockedExpectedPanel({ session, previousClose, dock }: PanelProps & { readonly dock: DockPlacement }) {
  const compact = !dock.showDetails;
  const style: CSSProperties = { top: dock.topPx, left: dock.leftPx, width: dock.widthPx, height: dock.heightPx };
  return (
    <div
      className="xh-panel"
      role="region"
      aria-label="예상체결 추이"
      aria-live="off"
      data-testid="expected-history-panel"
      data-mode="docked"
      style={style}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      <LatestExpectedRow session={session} previousClose={previousClose} compact={compact} />
      <ChartBody
        session={session}
        previousClose={previousClose}
        unmeasuredSize={{ width: dock.widthPx, height: dock.heightPx - (compact ? COMPACT_NOW_ROW_PX : NOW_ROW_PX) }}
      />
    </div>
  );
}

function FloatingPanel({
  label,
  ended = false,
  onClose,
  children,
}: {
  readonly label: string;
  readonly ended?: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  return (
    <div
      className="xh-panel"
      role="region"
      aria-label={label}
      aria-live="off"
      data-testid="order-expected-popover"
      data-mode="mini"
      data-ended={ended ? "" : undefined}
      style={{ height: FLOATING_PANEL_HEIGHT_PX }}
      onDoubleClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.stopPropagation()}
    >
      {children}
    </div>
  );
}

const FLOATING_CHART_SIZE: PanelSize = { width: FLOATING_PANEL_WIDTH_PX, height: FLOATING_PANEL_HEIGHT_PX - NOW_ROW_PX };

export function FloatingExpectedPanel({ session, previousClose, onClose }: PanelProps & { readonly onClose: () => void }) {
  return (
    <FloatingPanel label="예상체결 추이" onClose={onClose}>
      <LatestExpectedRow session={session} previousClose={previousClose} compact={false} />
      <ChartBody session={session} previousClose={previousClose} unmeasuredSize={FLOATING_CHART_SIZE} />
    </FloatingPanel>
  );
}

export function EndedExpectedPanel({
  session,
  previousClose,
  outcomePrice,
  onClose,
}: PanelProps & { readonly outcomePrice: number | null; readonly onClose: () => void }) {
  return (
    <FloatingPanel label={`${session.fullLabel} 종료 결과`} ended onClose={onClose}>
      <OutcomeRow session={session} previousClose={previousClose} outcomePrice={outcomePrice} />
      <ChartBody session={session} previousClose={previousClose} unmeasuredSize={FLOATING_CHART_SIZE} ended outcomePrice={outcomePrice} />
    </FloatingPanel>
  );
}
