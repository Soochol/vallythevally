import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { PreMarketDaySeries } from "../../api/generated/PreMarketDaySeries";
import { observeDensityAttr, readDensityCssPx } from "../../styles/cssDensity";
import {
  buildBreakoutSegments,
  buildChartGeometry,
  CHART_PANEL_GAP,
  CHART_VIEW_H,
  CHART_VIEW_W,
  classifyBreakout,
  computeHistoricalBand,
  formatKoreanWeekday,
  formatSecOfDay,
  formatShortDate,
  formatSignedPct,
  formatVolumeValue,
  formatWon,
  nearestBandAt,
  pointVolumeValue,
  PREMARKET_END_SEC,
  resolveComparePillY,
  SPOOF_WATCH_START_SEC,
  type VolumeUnit,
} from "./logic";

interface OverlayChartProps {
  readonly series: readonly PreMarketDaySeries[];
  readonly unit: VolumeUnit;
  readonly compareSeries: PreMarketDaySeries | null;
  readonly comparePinned: boolean;
  readonly onClearPin: () => void;
}

export function OverlayChart({
  series,
  unit,
  compareSeries,
  comparePinned,
  onClearPin,
}: OverlayChartProps) {
  const gradPrefix = useId().replace(/:/g, "");
  const priceAboveGradId = `${gradPrefix}-p-above`;
  const volAboveGradId = `${gradPrefix}-v-above`;
  const belowGradId = `${gradPrefix}-below`;

  const stageRef = useRef<HTMLDivElement>(null);
  const [stageSize, setStageSize] = useState<{ readonly width: number; readonly height: number }>({
    width: CHART_VIEW_W,
    height: CHART_VIEW_H,
  });
  const [pillHeight, setPillHeight] = useState(() => readDensityCssPx("--win-chip-h", 16) + 2);

  useEffect(() => {
    const node = stageRef.current;
    if (!node) return;
    const syncDensity = () => {
      const next = readDensityCssPx("--win-chip-h", 16) + 2;
      setPillHeight((prev) => (prev === next ? prev : next));
    };
    const sync = (width: number, height: number) => {
      const nextW = Math.round(width);
      const nextH = Math.round(height);
      if (nextW < 120 || nextH < 120) return;
      setStageSize((prev) => (prev.width === nextW && prev.height === nextH ? prev : { width: nextW, height: nextH }));
      syncDensity();
    };
    const rect = node.getBoundingClientRect();
    sync(rect.width, rect.height);
    const unobserveDensity = observeDensityAttr(syncDensity);
    if (typeof ResizeObserver === "undefined") return unobserveDensity;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      sync(entry.contentRect.width, entry.contentRect.height);
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
      unobserveDensity();
    };
  }, []);

  const focusSeries = series[series.length - 1] ?? null;
  const pastSeries = useMemo(
    () => (focusSeries ? series.slice(0, series.length - 1) : []),
    [series, focusSeries],
  );
  const populatedPastCount = useMemo(
    () => pastSeries.filter((day) => day.points.length > 0).length,
    [pastSeries],
  );

  const historicalBand = useMemo(
    () => computeHistoricalBand(pastSeries, unit),
    [pastSeries, unit],
  );

  const geom = useMemo(
    () => buildChartGeometry(series, focusSeries, historicalBand, unit, stageSize.width, stageSize.height),
    [series, focusSeries, historicalBand, unit, stageSize],
  );

  const priceSegments = useMemo(
    () =>
      focusSeries
        ? buildBreakoutSegments(
            focusSeries.points,
            historicalBand,
            (pt) => pt.expectedReturnPct,
            (bp) => bp.minPct,
            (bp) => bp.maxPct,
            geom.xOf,
            geom.yOf,
          )
        : [],
    [focusSeries, historicalBand, geom],
  );

  const volSegments = useMemo(
    () =>
      focusSeries
        ? buildBreakoutSegments(
            focusSeries.points,
            historicalBand,
            (pt) => pointVolumeValue(pt, unit),
            (bp) => bp.minVol,
            (bp) => bp.maxVol,
            geom.xOf,
            geom.yVolOf,
          )
        : [],
    [focusSeries, historicalBand, unit, geom],
  );

  const priceBandPolys = useMemo(() => {
    if (historicalBand.length < 2) return null;
    const outer = historicalBand
      .map((b) => `${geom.xOf(b.secOfDay).toFixed(1)},${geom.yOf(b.maxPct).toFixed(1)}`)
      .concat([...historicalBand].reverse().map((b) => `${geom.xOf(b.secOfDay).toFixed(1)},${geom.yOf(b.minPct).toFixed(1)}`))
      .join(" ");
    const inner = historicalBand
      .map((b) => `${geom.xOf(b.secOfDay).toFixed(1)},${geom.yOf(b.p75Pct).toFixed(1)}`)
      .concat([...historicalBand].reverse().map((b) => `${geom.xOf(b.secOfDay).toFixed(1)},${geom.yOf(b.p25Pct).toFixed(1)}`))
      .join(" ");
    const median = historicalBand
      .map((b) => `${geom.xOf(b.secOfDay).toFixed(1)},${geom.yOf(b.medianPct).toFixed(1)}`)
      .join(" ");
    const ceiling = historicalBand
      .map((b) => `${geom.xOf(b.secOfDay).toFixed(1)},${geom.yOf(b.maxPct).toFixed(1)}`)
      .join(" ");
    const floor = historicalBand
      .map((b) => `${geom.xOf(b.secOfDay).toFixed(1)},${geom.yOf(b.minPct).toFixed(1)}`)
      .join(" ");
    return { outer, inner, median, ceiling, floor };
  }, [historicalBand, geom]);

  const volBandPolys = useMemo(() => {
    if (historicalBand.length < 2) return null;
    const outer = historicalBand
      .map((b) => `${geom.xOf(b.secOfDay).toFixed(1)},${geom.yVolOf(b.maxVol).toFixed(1)}`)
      .concat([...historicalBand].reverse().map((b) => `${geom.xOf(b.secOfDay).toFixed(1)},${geom.yVolOf(b.minVol).toFixed(1)}`))
      .join(" ");
    const inner = historicalBand
      .map((b) => `${geom.xOf(b.secOfDay).toFixed(1)},${geom.yVolOf(b.p75Vol).toFixed(1)}`)
      .concat([...historicalBand].reverse().map((b) => `${geom.xOf(b.secOfDay).toFixed(1)},${geom.yVolOf(b.p25Vol).toFixed(1)}`))
      .join(" ");
    const median = historicalBand
      .map((b) => `${geom.xOf(b.secOfDay).toFixed(1)},${geom.yVolOf(b.medianVol).toFixed(1)}`)
      .join(" ");
    const ceiling = historicalBand
      .map((b) => `${geom.xOf(b.secOfDay).toFixed(1)},${geom.yVolOf(b.maxVol).toFixed(1)}`)
      .join(" ");
    return { outer, inner, median, ceiling };
  }, [historicalBand, geom]);

  const volBasePoly = useMemo(() => {
    if (!focusSeries || focusSeries.points.length < 2) return null;
    const pts = focusSeries.points;
    const top = pts
      .map((p) => `${geom.xOf(p.secOfDay).toFixed(1)},${geom.yVolOf(pointVolumeValue(p, unit)).toFixed(1)}`)
      .join(" ");
    const firstX = geom.xOf(pts[0]!.secOfDay).toFixed(1);
    const lastX = geom.xOf(pts[pts.length - 1]!.secOfDay).toFixed(1);
    const botY = geom.plotBottom.toFixed(1);
    return `${firstX},${botY} ${top} ${lastX},${botY}`;
  }, [focusSeries, geom, unit]);

  const comparePaths = useMemo(() => {
    if (!compareSeries || compareSeries.points.length === 0) return null;
    const pts = compareSeries.points;
    const lastPt = pts[pts.length - 1]!;
    const priceLine =
      pts.length >= 2
        ? pts.map((p) => `${geom.xOf(p.secOfDay).toFixed(1)},${geom.yOf(p.expectedReturnPct).toFixed(1)}`).join(" ")
        : null;
    const volLine =
      pts.length >= 2
        ? pts.map((p) => `${geom.xOf(p.secOfDay).toFixed(1)},${geom.yVolOf(pointVolumeValue(p, unit)).toFixed(1)}`).join(" ")
        : null;
    const volArea =
      volLine !== null
        ? `${geom.xOf(pts[0]!.secOfDay).toFixed(1)},${geom.plotBottom.toFixed(1)} ${volLine} ${geom.xOf(lastPt.secOfDay).toFixed(1)},${geom.plotBottom.toFixed(1)}`
        : null;
    return {
      date: compareSeries.date,
      lastPt,
      lastX: geom.xOf(lastPt.secOfDay),
      lastPriceY: geom.yOf(lastPt.expectedReturnPct),
      lastVolY: geom.yVolOf(pointVolumeValue(lastPt, unit)),
      priceLine,
      volLine,
      volArea,
    };
  }, [compareSeries, geom, unit]);

  const isFocusWaiting = focusSeries !== null && focusSeries.source === "flow" && focusSeries.points.length === 0;
  const isFocusLive = focusSeries !== null && focusSeries.source === "flow" && focusSeries.points.length > 0;
  const lastFocusPt = focusSeries && focusSeries.points.length > 0 ? focusSeries.points[focusSeries.points.length - 1]! : null;
  const lastBand = lastFocusPt ? nearestBandAt(historicalBand, lastFocusPt.secOfDay) : null;

  const priceEndState = lastFocusPt
    ? classifyBreakout(lastFocusPt.expectedReturnPct, lastBand, (bp) => bp.minPct, (bp) => bp.maxPct)
    : "solo";
  const volEndState = lastFocusPt
    ? classifyBreakout(pointVolumeValue(lastFocusPt, unit), lastBand, (bp) => bp.minVol, (bp) => bp.maxVol)
    : "solo";

  const pillHalf = pillHeight / 2;
  const pillMargin = pillHalf + 1;
  const pillTextY = pillHeight * 0.2;
  const focusPricePillY = lastFocusPt
    ? Math.max(geom.plotTop + pillMargin, Math.min(geom.priceBottom - pillMargin, geom.yOf(lastFocusPt.expectedReturnPct)))
    : null;
  const focusVolPillY = lastFocusPt
    ? Math.max(geom.volTop + pillMargin, Math.min(geom.plotBottom - pillMargin, geom.yVolOf(pointVolumeValue(lastFocusPt, unit))))
    : null;

  const comparePricePillY = comparePaths
    ? resolveComparePillY(comparePaths.lastPriceY, focusPricePillY, geom.plotTop + pillMargin, geom.priceBottom - pillMargin, pillHeight + 2)
    : null;
  const compareVolPillY = comparePaths
    ? resolveComparePillY(comparePaths.lastVolY, focusVolPillY, geom.volTop + pillMargin, geom.plotBottom - pillMargin, pillHeight + 2)
    : null;

  const spoofX = geom.xOf(SPOOF_WATCH_START_SEC);
  const spoofW = Math.max(0, geom.xOf(PREMARKET_END_SEC) - spoofX);
  const dividerY = geom.priceBottom + CHART_PANEL_GAP / 2;
  const bandDimmed = comparePaths !== null;

  return (
    <div className="pm-chart-pane" data-testid="premarket-compare-pane">
      <div className="pm-chart-wrap" data-testid="premarket-chart-wrap">
        {comparePaths !== null && (
          <div
            className="pm-cmp-chip"
            data-testid="premarket-compare-chip"
            data-date={comparePaths.date}
            data-pinned={comparePinned}
          >
            <span className="pm-cmp-swatch" aria-hidden="true" />
            <span className="pm-cmp-date">
              {formatShortDate(comparePaths.date)}({formatKoreanWeekday(comparePaths.date)})
              {comparePinned ? " 고정" : ""}
            </span>
            <span className="pm-cmp-meta">
              {formatSignedPct(comparePaths.lastPt.expectedReturnPct)} · {formatWon(comparePaths.lastPt.expectedPriceWon)}원 ·{" "}
              {formatVolumeValue(pointVolumeValue(comparePaths.lastPt, unit), unit)}
            </span>
            {comparePinned && (
              <button
                type="button"
                className="pm-cmp-close"
                data-testid="premarket-compare-unpin"
                aria-label="비교 고정 해제"
                onClick={onClearPin}
              >
                ×
              </button>
            )}
          </div>
        )}

        <div ref={stageRef} className="pm-svg-stage">
          <svg
            className="pm-chart-svg"
            data-testid="premarket-overlay-chart"
            viewBox={`0 0 ${geom.viewWidth} ${geom.viewHeight}`}
            role="img"
            aria-label="장전 예상체결가 및 예상체결량 과거 범위 대비 차트"
          >
            <defs>
              <linearGradient id={priceAboveGradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" className="pm-stop-price-above-top" />
                <stop offset="100%" className="pm-stop-price-above-bot" />
              </linearGradient>
              <linearGradient id={volAboveGradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" className="pm-stop-vol-above-top" />
                <stop offset="100%" className="pm-stop-vol-above-bot" />
              </linearGradient>
              <linearGradient id={belowGradId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" className="pm-stop-below-top" />
                <stop offset="100%" className="pm-stop-below-bot" />
              </linearGradient>
            </defs>

            <rect
              className="pm-spoof-zone"
              x={spoofX}
              y={geom.plotTop}
              width={spoofW}
              height={geom.plotBottom - geom.plotTop}
            />
            <line
              className="pm-spoof-border"
              x1={spoofX}
              y1={geom.plotTop}
              x2={spoofX}
              y2={geom.plotBottom}
            />

            {geom.yTicks.map((tick) => {
              const y = geom.yOf(tick);
              const isZero = tick === 0;
              return (
                <g key={tick}>
                  <line
                    className={isZero ? "pm-zero-line" : "pm-grid-line"}
                    x1={geom.plotLeft}
                    y1={y}
                    x2={geom.plotRight}
                    y2={y}
                  />
                  <text
                    className={isZero ? "pm-axis-zero" : "pm-axis-text"}
                    x={geom.plotLeft - 7}
                    y={y + 3.5}
                    textAnchor="end"
                  >
                    {`${tick > 0 ? "+" : ""}${tick.toFixed(1)}%`}
                  </text>
                </g>
              );
            })}

            {priceBandPolys !== null && (
              <g className="pm-band-group" data-testid="premarket-price-band" data-dimmed={bandDimmed}>
                <polygon className="pm-band-outer" points={priceBandPolys.outer} />
                <polygon className="pm-band-inner" points={priceBandPolys.inner} />
                <polyline className="pm-band-median" points={priceBandPolys.median} />
                <polyline className="pm-band-max" points={priceBandPolys.ceiling} />
                <polyline className="pm-band-min" points={priceBandPolys.floor} />
              </g>
            )}

            {focusSeries && priceSegments.length > 0 && (
              <g data-testid="premarket-price-series" data-date={focusSeries.date}>
                {priceSegments.map((seg) =>
                  seg.excessPoly !== null ? (
                    <polygon
                      key={`px-${seg.key}`}
                      className="pm-excess-fill"
                      data-testid={seg.state === "above" ? "premarket-price-breakout" : "premarket-price-below"}
                      data-kind="price"
                      data-state={seg.state}
                      points={seg.excessPoly}
                      fill={`url(#${seg.state === "above" ? priceAboveGradId : belowGradId})`}
                    />
                  ) : null,
                )}
                {priceSegments.map((seg) => (
                  <line
                    key={`ps-${seg.key}`}
                    className="pm-focus-seg"
                    data-kind="price"
                    data-state={seg.state}
                    x1={seg.x0}
                    y1={seg.y0}
                    x2={seg.x1}
                    y2={seg.y1}
                  />
                ))}
              </g>
            )}

            {comparePaths !== null && comparePricePillY !== null && (
              <g data-testid="premarket-compare-price-series" data-date={comparePaths.date}>
                {comparePaths.priceLine !== null && (
                  <polyline className="pm-cmp-line" points={comparePaths.priceLine} />
                )}
                <circle
                  className="pm-cmp-dot"
                  cx={comparePaths.lastX}
                  cy={comparePaths.lastPriceY}
                  r={3.8}
                />
                <g transform={`translate(${(geom.plotRight + 5).toFixed(1)}, ${comparePricePillY.toFixed(1)})`}>
                  <rect className="pm-cmp-pill-bg" x={0} y={-pillHalf} width={52} height={pillHeight} rx={pillHalf} />
                  <text className="pm-cmp-pill-text" x={26} y={pillTextY} textAnchor="middle">
                    {formatSignedPct(comparePaths.lastPt.expectedReturnPct, 1)}
                  </text>
                </g>
              </g>
            )}

            {focusSeries && lastFocusPt && focusPricePillY !== null && (
              <g>
                {isFocusLive && (
                  <line
                    className="pm-live-guide"
                    x1={geom.xOf(lastFocusPt.secOfDay)}
                    y1={geom.plotTop}
                    x2={geom.xOf(lastFocusPt.secOfDay)}
                    y2={geom.plotBottom}
                  />
                )}
                {(isFocusLive || priceEndState === "above") && (
                  <circle
                    className="pm-end-pulse"
                    data-kind="price"
                    data-state={priceEndState}
                    cx={geom.xOf(lastFocusPt.secOfDay)}
                    cy={geom.yOf(lastFocusPt.expectedReturnPct)}
                    r={9}
                  />
                )}
                <circle
                  className="pm-focus-dot"
                  data-testid={focusSeries.points.length === 1 ? `premarket-single-point-${focusSeries.date}` : undefined}
                  data-kind="price"
                  data-state={priceEndState}
                  cx={geom.xOf(lastFocusPt.secOfDay)}
                  cy={geom.yOf(lastFocusPt.expectedReturnPct)}
                  r={4.2}
                />
                <g transform={`translate(${(geom.plotRight + 5).toFixed(1)}, ${focusPricePillY.toFixed(1)})`}>
                  <rect
                    className="pm-end-pill-bg"
                    data-kind="price"
                    data-state={priceEndState}
                    x={0}
                    y={-pillHalf}
                    width={52}
                    height={pillHeight}
                    rx={pillHalf}
                  />
                  <text
                    className="pm-end-pill-text"
                    data-state={priceEndState}
                    x={26}
                    y={pillTextY}
                    textAnchor="middle"
                  >
                    {formatSignedPct(lastFocusPt.expectedReturnPct, 1)}
                  </text>
                </g>
              </g>
            )}

            <line
              className="pm-panel-sep"
              x1={geom.plotLeft}
              y1={dividerY}
              x2={geom.plotRight}
              y2={dividerY}
            />
            <text className="pm-panel-tag" x={geom.plotLeft + 4} y={geom.plotTop + 11}>
              예상가
            </text>
            <text className="pm-panel-tag" x={geom.plotLeft + 4} y={geom.volTop + 11}>
              예상물량
            </text>

            <line
              className="pm-grid-line"
              x1={geom.plotLeft}
              y1={geom.plotBottom}
              x2={geom.plotRight}
              y2={geom.plotBottom}
            />
            <text className="pm-axis-text" x={geom.plotLeft - 7} y={geom.volTop + 4} textAnchor="end">
              {formatVolumeValue(geom.maxVol, unit, unit === "qty")}
            </text>
            <text className="pm-axis-text" x={geom.plotLeft - 7} y={geom.plotBottom + 2} textAnchor="end">
              0
            </text>

            {volBandPolys !== null && (
              <g className="pm-band-group" data-testid="premarket-vol-band" data-dimmed={bandDimmed}>
                <polygon className="pm-band-outer" points={volBandPolys.outer} />
                <polygon className="pm-band-inner" points={volBandPolys.inner} />
                <polyline className="pm-band-median" points={volBandPolys.median} />
                <polyline className="pm-band-max" points={volBandPolys.ceiling} />
              </g>
            )}

            {focusSeries && focusSeries.points.length === 1 && lastFocusPt && (
              <rect
                className="pm-vol-single"
                data-testid="premarket-vol-series"
                data-state={volEndState}
                x={geom.xOf(lastFocusPt.secOfDay) - 5}
                y={geom.yVolOf(pointVolumeValue(lastFocusPt, unit))}
                width={10}
                height={Math.max(2, geom.plotBottom - geom.yVolOf(pointVolumeValue(lastFocusPt, unit)))}
                rx={3}
              />
            )}

            {focusSeries && volSegments.length > 0 && (
              <g data-testid="premarket-vol-series" data-date={focusSeries.date}>
                {volBasePoly !== null && <polygon className="pm-vol-base-fill" points={volBasePoly} />}
                {volSegments.map((seg) =>
                  seg.excessPoly !== null ? (
                    <polygon
                      key={`vx-${seg.key}`}
                      className="pm-excess-fill"
                      data-testid={seg.state === "above" ? "premarket-vol-breakout" : "premarket-vol-below"}
                      data-kind="vol"
                      data-state={seg.state}
                      points={seg.excessPoly}
                      fill={`url(#${seg.state === "above" ? volAboveGradId : belowGradId})`}
                    />
                  ) : null,
                )}
                {volSegments.map((seg) => (
                  <line
                    key={`vs-${seg.key}`}
                    className="pm-focus-seg"
                    data-kind="vol"
                    data-state={seg.state}
                    x1={seg.x0}
                    y1={seg.y0}
                    x2={seg.x1}
                    y2={seg.y1}
                  />
                ))}
              </g>
            )}

            {comparePaths !== null && compareVolPillY !== null && (
              <g data-testid="premarket-compare-vol-series" data-date={comparePaths.date}>
                {comparePaths.volArea !== null && (
                  <polygon className="pm-cmp-area" points={comparePaths.volArea} />
                )}
                {comparePaths.volLine !== null && (
                  <polyline className="pm-cmp-line" points={comparePaths.volLine} />
                )}
                <circle
                  className="pm-cmp-dot"
                  cx={comparePaths.lastX}
                  cy={comparePaths.lastVolY}
                  r={3.6}
                />
                <g transform={`translate(${(geom.plotRight + 5).toFixed(1)}, ${compareVolPillY.toFixed(1)})`}>
                  <rect className="pm-cmp-pill-bg" x={0} y={-pillHalf} width={52} height={pillHeight} rx={pillHalf} />
                  <text className="pm-cmp-pill-text" x={26} y={pillTextY} textAnchor="middle">
                    {formatVolumeValue(pointVolumeValue(comparePaths.lastPt, unit), unit, unit === "qty")}
                  </text>
                </g>
              </g>
            )}

            {focusSeries && lastFocusPt && focusVolPillY !== null && (
              <g>
                {(isFocusLive || volEndState === "above") && (
                  <circle
                    className="pm-end-pulse"
                    data-kind="vol"
                    data-state={volEndState}
                    cx={geom.xOf(lastFocusPt.secOfDay)}
                    cy={geom.yVolOf(pointVolumeValue(lastFocusPt, unit))}
                    r={8.5}
                  />
                )}
                <circle
                  className="pm-focus-dot"
                  data-kind="vol"
                  data-state={volEndState}
                  cx={geom.xOf(lastFocusPt.secOfDay)}
                  cy={geom.yVolOf(pointVolumeValue(lastFocusPt, unit))}
                  r={4}
                />
                <g transform={`translate(${(geom.plotRight + 5).toFixed(1)}, ${focusVolPillY.toFixed(1)})`}>
                  <rect
                    className="pm-end-pill-bg"
                    data-kind="vol"
                    data-state={volEndState}
                    x={0}
                    y={-pillHalf}
                    width={52}
                    height={pillHeight}
                    rx={pillHalf}
                  />
                  <text
                    className="pm-end-pill-text"
                    data-state={volEndState}
                    x={26}
                    y={pillTextY}
                    textAnchor="middle"
                  >
                    {formatVolumeValue(pointVolumeValue(lastFocusPt, unit), unit, unit === "qty")}
                  </text>
                </g>
              </g>
            )}

            {geom.xTicks.map((sec) => (
              <text
                key={sec}
                className="pm-axis-text"
                x={geom.xOf(sec)}
                y={geom.viewHeight - 7}
                textAnchor="middle"
              >
                {formatSecOfDay(sec, false)}
              </text>
            ))}
          </svg>

          {isFocusWaiting && populatedPastCount > 0 && comparePaths === null && (
            <div className="pm-waiting-hint" data-testid="premarket-waiting-hint">
              과거 {populatedPastCount}일 범위
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
