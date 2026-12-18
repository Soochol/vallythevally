import {
  memo,
  useCallback,
  useMemo,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import type { MarketOverviewRrg } from "../../api/generated/MarketOverviewRrg";
import type { MarketOverviewRrgQuadrant } from "../../api/generated/MarketOverviewRrgQuadrant";
import type { MarketOverviewRrgSeries } from "../../api/generated/MarketOverviewRrgSeries";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import { useMarketPro } from "../../session/marketOverview";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { CardShell, EmptyNote, Loaded, PartView, ScopeBasisBadge } from "./CardPart";
import { formatCount, signedRate, toneOf } from "./marketFormat";
import type { RrgMode } from "./marketUrlState";
import {
  RRG_QUADRANT_LABEL,
  computeRrgBounds,
  formatRrgIndex,
  projectRrgPoint,
  rrgQuadrantLabel,
  type Point2D,
} from "./proFormat";
import {
  QUADRANT_PILL_WIDTH,
  RRG_PAD_B,
  RRG_PAD_L,
  RRG_PAD_R,
  RRG_PAD_T,
  RRG_SVG_H,
  RRG_SVG_W,
  RRG_TRAIL_THRESHOLD,
  labelBoxOf,
  pickTrailCodes,
  placeNodeLabels,
  resolveActiveLabel,
  type LabelBox,
  type RrgTrailLimit,
} from "./rrgPlotModel";
import { RrgSeriesMark, RrgSeriesOverlay } from "./RrgSeriesMark";

const RRG_SKELETON = { shape: "chart", minHeight: "var(--mk-skeleton-rrg)" } as const;

export interface RrgPinRequest {
  code: string;
  seq: number;
}

type QuadrantFilter = "all" | MarketOverviewRrgQuadrant;
type TrailLimitOption = "12" | "30" | "all";

const RRG_MODES: readonly SegmentedOption<RrgMode>[] = [
  { value: "themes", label: "테마" },
  { value: "sectors", label: "업종" },
];

const TRAIL_LIMIT_OPTIONS: readonly SegmentedOption<TrailLimitOption>[] = [
  { value: "12", label: "상위 12" },
  { value: "30", label: "30" },
  { value: "all", label: "전체" },
];

const QUADRANT_FILTERS: readonly { id: QuadrantFilter; label: string }[] = [
  { id: "all", label: "전체" },
  { id: "leading", label: RRG_QUADRANT_LABEL.leading },
  { id: "improving", label: RRG_QUADRANT_LABEL.improving },
  { id: "weakening", label: RRG_QUADRANT_LABEL.weakening },
  { id: "lagging", label: RRG_QUADRANT_LABEL.lagging },
];

function parseTrailLimit(value: TrailLimitOption): RrgTrailLimit {
  if (value === "12") return 12;
  if (value === "30") return 30;
  return "all";
}

function formatTrailLimit(limit: RrgTrailLimit): TrailLimitOption {
  return limit === "all" ? "all" : (String(limit) as TrailLimitOption);
}

interface RestDotEntry {
  code: string;
  quadrant: MarketOverviewRrgQuadrant;
  cx: number;
  cy: number;
}

const RrgRestDots = memo(function RrgRestDots({ dots }: { dots: readonly RestDotEntry[] }) {
  if (dots.length === 0) return null;
  return (
    <g className="mk-rrg-rest-layer">
      {dots.map((dot) => (
        <circle
          key={dot.code}
          className="mk-rrg-rest"
          data-code={dot.code}
          data-quadrant={dot.quadrant}
          cx={dot.cx}
          cy={dot.cy}
          r={2.6}
        />
      ))}
    </g>
  );
});

function projectPlotPoint(
  point: { rsRatio: number; rsMomentum: number },
  bounds: ReturnType<typeof computeRrgBounds>,
): Point2D {
  const innerW = RRG_SVG_W - RRG_PAD_L - RRG_PAD_R;
  const innerH = RRG_SVG_H - RRG_PAD_T - RRG_PAD_B;
  const raw = projectRrgPoint(point, bounds, innerW, innerH, 0);
  return { x: RRG_PAD_L + raw.x, y: RRG_PAD_T + raw.y };
}

function integerTicks(min: number, max: number): number[] {
  const start = Math.ceil(min);
  const end = Math.floor(max);
  const span = Math.max(1, end - start);
  const step = span > 10 ? Math.ceil(span / 8) : 1;
  const ticks: number[] = [];
  for (let v = start; v <= end; v += step) ticks.push(v);
  if (!ticks.includes(100) && min <= 100 && max >= 100) {
    ticks.push(100);
    ticks.sort((a, b) => a - b);
  }
  return ticks;
}

function codeFromTarget(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  return target.closest("[data-code]")?.getAttribute("data-code") ?? null;
}

function RrgPlot({
  seriesList,
  externalPin,
}: {
  seriesList: readonly MarketOverviewRrgSeries[];
  externalPin: RrgPinRequest | null;
}) {
  const [hoveredCode, setHoveredCode] = useState<string | null>(null);
  const [focusVisibleCode, setFocusVisibleCode] = useState<string | null>(null);
  const [localPin, setLocalPin] = useState<{ code: string | null; afterSeq: number }>({ code: null, afterSeq: 0 });
  const [localFilter, setLocalFilter] = useState<{ value: QuadrantFilter; afterSeq: number }>({ value: "all", afterSeq: 0 });
  const [userTrailLimit, setUserTrailLimit] = useState<RrgTrailLimit | null>(null);

  const extSeq = externalPin?.seq ?? 0;
  const hasExternalMatch =
    externalPin !== null && seriesList.some((series) => series.code === externalPin.code);
  const pinnedCode =
    hasExternalMatch && extSeq > localPin.afterSeq ? externalPin.code : localPin.code;
  const rawQuadrantFilter: QuadrantFilter =
    hasExternalMatch && extSeq > localFilter.afterSeq ? "all" : localFilter.value;

  const quadrantCounts = useMemo(() => {
    const counts: Record<QuadrantFilter, number> = {
      all: seriesList.length,
      leading: 0,
      improving: 0,
      weakening: 0,
      lagging: 0,
    };
    for (const series of seriesList) counts[series.quadrant] += 1;
    return counts;
  }, [seriesList]);

  const quadrantFilter: QuadrantFilter =
    rawQuadrantFilter !== "all" && quadrantCounts[rawQuadrantFilter] === 0
      ? "all"
      : rawQuadrantFilter;

  const showTrailLimit = seriesList.length > RRG_TRAIL_THRESHOLD;
  const trailLimit: RrgTrailLimit = showTrailLimit ? (userTrailLimit ?? 12) : "all";

  const plotList = useMemo(() => {
    if (quadrantFilter === "all") return seriesList;
    return seriesList.filter((series) => series.quadrant === quadrantFilter);
  }, [seriesList, quadrantFilter]);

  const effectivePinnedCode = useMemo(
    () =>
      pinnedCode !== null && plotList.some((series) => series.code === pinnedCode)
        ? pinnedCode
        : null,
    [plotList, pinnedCode],
  );

  const effectiveHoveredCode = useMemo(
    () =>
      hoveredCode !== null && plotList.some((series) => series.code === hoveredCode)
        ? hoveredCode
        : null,
    [plotList, hoveredCode],
  );

  const activeCode = effectiveHoveredCode ?? effectivePinnedCode;
  const activeSeries =
    (activeCode !== null ? plotList.find((series) => series.code === activeCode) : undefined) ??
    plotList[0];

  const bounds = useMemo(() => computeRrgBounds(seriesList), [seriesList]);
  const center = useMemo(() => projectPlotPoint({ rsRatio: 100, rsMomentum: 100 }, bounds), [bounds]);
  const xTicks = useMemo(() => integerTicks(bounds.minX, bounds.maxX), [bounds]);
  const yTicks = useMemo(() => integerTicks(bounds.minY, bounds.maxY), [bounds]);

  const projectedEntries = useMemo(
    () =>
      plotList
        .map((series) => {
          const projected = series.points.map((point) => projectPlotPoint(point, bounds));
          const head = projected.at(-1);
          if (head === undefined) return null;
          return { series, projected, head };
        })
        .filter((entry): entry is NonNullable<typeof entry> => entry !== null),
    [plotList, bounds],
  );

  const baseTrailCodes = useMemo(
    () => pickTrailCodes(plotList, trailLimit, effectivePinnedCode, null),
    [plotList, trailLimit, effectivePinnedCode],
  );

  const hoveredRestCode =
    effectiveHoveredCode !== null && !baseTrailCodes.has(effectiveHoveredCode)
      ? effectiveHoveredCode
      : null;

  const trailCodes = useMemo(
    () =>
      hoveredRestCode === null
        ? baseTrailCodes
        : pickTrailCodes(plotList, trailLimit, effectivePinnedCode, hoveredRestCode),
    [baseTrailCodes, plotList, trailLimit, effectivePinnedCode, hoveredRestCode],
  );

  const baseTrailEntries = useMemo(
    () => projectedEntries.filter((entry) => baseTrailCodes.has(entry.series.code)),
    [projectedEntries, baseTrailCodes],
  );

  const labelPositions = useMemo(
    () => placeNodeLabels(baseTrailEntries, center),
    [baseTrailEntries, center],
  );

  const placedLabelBoxes = useMemo<readonly LabelBox[]>(() => {
    const boxes: LabelBox[] = [];
    for (const entry of baseTrailEntries) {
      const placed = labelPositions.get(entry.series.code);
      if (placed !== undefined) {
        boxes.push(labelBoxOf(placed, entry.series.name));
      }
    }
    return boxes;
  }, [baseTrailEntries, labelPositions]);

  const { trailEntries, restDots } = useMemo(() => {
    const trails: typeof projectedEntries = [];
    const rest: RestDotEntry[] = [];
    for (const entry of projectedEntries) {
      if (trailCodes.has(entry.series.code)) {
        trails.push(entry);
      } else {
        rest.push({
          code: entry.series.code,
          quadrant: entry.series.quadrant,
          cx: entry.head.x,
          cy: entry.head.y,
        });
      }
    }
    return { trailEntries: trails, restDots: rest };
  }, [projectedEntries, trailCodes]);

  const togglePin = useCallback(
    (code: string) => {
      setLocalPin((current) => {
        const currentPinned =
          hasExternalMatch && extSeq > current.afterSeq ? externalPin!.code : current.code;
        return { code: currentPinned === code ? null : code, afterSeq: extSeq };
      });
    },
    [extSeq, externalPin, hasExternalMatch],
  );

  const selectFilter = (next: QuadrantFilter) => {
    if (next !== "all" && quadrantCounts[next] === 0) return;
    setLocalFilter({ value: next, afterSeq: extSeq });
  };

  const handlePointerOver = useCallback((event: PointerEvent<SVGSVGElement | HTMLUListElement>) => {
    const code = codeFromTarget(event.target);
    if (code !== null) setHoveredCode(code);
  }, []);

  const handlePointerOut = useCallback((event: PointerEvent<SVGSVGElement | HTMLUListElement>) => {
    const leaving = codeFromTarget(event.target);
    if (leaving === null) return;
    const related =
      event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)
        ? codeFromTarget(event.relatedTarget)
        : null;
    if (related === null) {
      setHoveredCode((current) => (current === leaving ? null : current));
    }
  }, []);

  const handleFocus = useCallback((event: FocusEvent<SVGSVGElement | HTMLUListElement>) => {
    const code = codeFromTarget(event.target);
    if (code !== null) {
      setHoveredCode(code);
      const visible = event.target instanceof Element && event.target.matches(":focus-visible");
      setFocusVisibleCode(visible ? code : null);
    }
  }, []);

  const handleBlur = useCallback((event: FocusEvent<SVGSVGElement | HTMLUListElement>) => {
    const leaving = codeFromTarget(event.target);
    if (leaving === null) return;
    const related =
      event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)
        ? codeFromTarget(event.relatedTarget)
        : null;
    if (related === null) {
      setHoveredCode((current) => (current === leaving ? null : current));
      setFocusVisibleCode((current) => (current === leaving ? null : current));
    }
  }, []);

  const handleSvgClick = useCallback(
    (event: MouseEvent<SVGSVGElement>) => {
      const code = codeFromTarget(event.target);
      if (code === null) return;
      if (event.target instanceof Element && event.target.classList.contains("mk-rrg-pin-hit")) {
        const seriesNode = Array.from(event.currentTarget.querySelectorAll<SVGGElement>(".mk-rrg-series")).find(
          (node) => node.getAttribute("data-code") === code,
        );
        seriesNode?.focus({ preventScroll: true });
      }
      togglePin(code);
    },
    [togglePin],
  );

  const handleClick = useCallback(
    (event: MouseEvent<HTMLUListElement>) => {
      const code = codeFromTarget(event.target);
      if (code !== null) togglePin(code);
    },
    [togglePin],
  );

  const handleSvgKeyDown = useCallback(
    (event: KeyboardEvent<SVGSVGElement>) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const code = codeFromTarget(event.target);
      if (code === null) return;
      event.preventDefault();
      togglePin(code);
    },
    [togglePin],
  );

  if (seriesList.length === 0 || activeSeries === undefined) {
    return <EmptyNote>표시할 궤적 자료가 없습니다</EmptyNote>;
  }

  const activeLast = activeSeries.points.at(-1);
  const activeFirst = activeSeries.points[0];

  const ratioDelta =
    activeLast !== undefined && activeFirst !== undefined && activeSeries.points.length > 1
      ? activeLast.rsRatio - activeFirst.rsRatio
      : null;
  const momDelta =
    activeLast !== undefined && activeFirst !== undefined && activeSeries.points.length > 1
      ? activeLast.rsMomentum - activeFirst.rsMomentum
      : null;

  const activeEntry = trailEntries.find((entry) => entry.series.code === activeSeries.code);
  const pinnedEntry =
    effectivePinnedCode !== null
      ? trailEntries.find((entry) => entry.series.code === effectivePinnedCode)
      : undefined;
  const activeOverlayPlaced =
    activeEntry === undefined
      ? undefined
      : (labelPositions.get(activeEntry.series.code) ??
        resolveActiveLabel(activeEntry.series.name, activeEntry.head, center, placedLabelBoxes));

  return (
    <div className="mk-rrg-layout">
      <div className="mk-rrg-plot-wrap">
        <svg
          className="mk-rrg-svg"
          viewBox={`0 0 ${RRG_SVG_W} ${RRG_SVG_H}`}
          data-has-active={activeCode !== null ? "true" : "false"}
          role="img"
          aria-label={`순환 지도 4분면 그래프 ${plotList.length}개 궤적`}
          onPointerOver={handlePointerOver}
          onPointerOut={handlePointerOut}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onClick={handleSvgClick}
          onKeyDown={handleSvgKeyDown}
        >
          <rect className="mk-rrg-bg" data-quadrant="improving" x={RRG_PAD_L} y={RRG_PAD_T} width={center.x - RRG_PAD_L} height={center.y - RRG_PAD_T} />
          <rect className="mk-rrg-bg" data-quadrant="leading" x={center.x} y={RRG_PAD_T} width={RRG_SVG_W - RRG_PAD_R - center.x} height={center.y - RRG_PAD_T} />
          <rect className="mk-rrg-bg" data-quadrant="lagging" x={RRG_PAD_L} y={center.y} width={center.x - RRG_PAD_L} height={RRG_SVG_H - RRG_PAD_B - center.y} />
          <rect className="mk-rrg-bg" data-quadrant="weakening" x={center.x} y={center.y} width={RRG_SVG_W - RRG_PAD_R - center.x} height={RRG_SVG_H - RRG_PAD_B - center.y} />

          {xTicks.map((tick) => {
            const x = projectPlotPoint({ rsRatio: tick, rsMomentum: 100 }, bounds).x;
            return (
              <g key={`xt-${tick}`}>
                {tick !== 100 && <line className="mk-rrg-grid" x1={x} y1={RRG_PAD_T} x2={x} y2={RRG_SVG_H - RRG_PAD_B} />}
                <text className="mk-rrg-tick mk-num" data-base={tick === 100 ? "true" : undefined} x={x} y={RRG_SVG_H - RRG_PAD_B + 16} textAnchor="middle">
                  {tick}
                </text>
              </g>
            );
          })}
          {yTicks.map((tick) => {
            const y = projectPlotPoint({ rsRatio: 100, rsMomentum: tick }, bounds).y;
            return (
              <g key={`yt-${tick}`}>
                {tick !== 100 && <line className="mk-rrg-grid" x1={RRG_PAD_L} y1={y} x2={RRG_SVG_W - RRG_PAD_R} y2={y} />}
                <text className="mk-rrg-tick mk-num" data-base={tick === 100 ? "true" : undefined} x={RRG_PAD_L - 10} y={y + 4} textAnchor="end">
                  {tick}
                </text>
              </g>
            );
          })}

          <rect className="mk-rrg-frame" x={RRG_PAD_L} y={RRG_PAD_T} width={RRG_SVG_W - RRG_PAD_L - RRG_PAD_R} height={RRG_SVG_H - RRG_PAD_T - RRG_PAD_B} />
          <line className="mk-rrg-axis" x1={center.x} y1={RRG_PAD_T} x2={center.x} y2={RRG_SVG_H - RRG_PAD_B} />
          <line className="mk-rrg-axis" x1={RRG_PAD_L} y1={center.y} x2={RRG_SVG_W - RRG_PAD_R} y2={center.y} />

          <g className="mk-rrg-origin" aria-hidden="true">
            <rect x={center.x - 15} y={center.y - 9} width={30} height={18} rx={2} />
            <text className="mk-num" x={center.x} y={center.y + 4} textAnchor="middle">100</text>
          </g>

          <g className="mk-rrg-quad-pill" data-quadrant="improving">
            <rect x={RRG_PAD_L + 10} y={RRG_PAD_T + 10} width={QUADRANT_PILL_WIDTH.improving} height={22} rx={2} />
            <text className="mk-rrg-quad-text" data-quadrant="improving" x={RRG_PAD_L + 10 + QUADRANT_PILL_WIDTH.improving / 2} y={RRG_PAD_T + 25} textAnchor="middle">{rrgQuadrantLabel("improving")}</text>
          </g>
          <g className="mk-rrg-quad-pill" data-quadrant="leading">
            <rect x={RRG_SVG_W - RRG_PAD_R - 10 - QUADRANT_PILL_WIDTH.leading} y={RRG_PAD_T + 10} width={QUADRANT_PILL_WIDTH.leading} height={22} rx={2} />
            <text className="mk-rrg-quad-text" data-quadrant="leading" x={RRG_SVG_W - RRG_PAD_R - 10 - QUADRANT_PILL_WIDTH.leading / 2} y={RRG_PAD_T + 25} textAnchor="middle">{rrgQuadrantLabel("leading")}</text>
          </g>
          <g className="mk-rrg-quad-pill" data-quadrant="lagging">
            <rect x={RRG_PAD_L + 10} y={RRG_SVG_H - RRG_PAD_B - 32} width={QUADRANT_PILL_WIDTH.lagging} height={22} rx={2} />
            <text className="mk-rrg-quad-text" data-quadrant="lagging" x={RRG_PAD_L + 10 + QUADRANT_PILL_WIDTH.lagging / 2} y={RRG_SVG_H - RRG_PAD_B - 17} textAnchor="middle">{rrgQuadrantLabel("lagging")}</text>
          </g>
          <g className="mk-rrg-quad-pill" data-quadrant="weakening">
            <rect x={RRG_SVG_W - RRG_PAD_R - 10 - QUADRANT_PILL_WIDTH.weakening} y={RRG_SVG_H - RRG_PAD_B - 32} width={QUADRANT_PILL_WIDTH.weakening} height={22} rx={2} />
            <text className="mk-rrg-quad-text" data-quadrant="weakening" x={RRG_SVG_W - RRG_PAD_R - 10 - QUADRANT_PILL_WIDTH.weakening / 2} y={RRG_SVG_H - RRG_PAD_B - 17} textAnchor="middle">{rrgQuadrantLabel("weakening")}</text>
          </g>

          <text className="mk-rrg-axis-caption" x={(RRG_PAD_L + RRG_SVG_W - RRG_PAD_R) / 2} y={RRG_SVG_H - 10} textAnchor="middle">RS-Ratio (상대강도 · 100 기준)</text>
          <text className="mk-rrg-axis-caption" x={16} y={(RRG_PAD_T + RRG_SVG_H - RRG_PAD_B) / 2} textAnchor="middle" transform={`rotate(-90 16 ${(RRG_PAD_T + RRG_SVG_H - RRG_PAD_B) / 2})`}>RS-Momentum</text>

          <RrgRestDots dots={restDots} />

          {trailEntries.map(({ series, projected, head }) => {
            const isActive = activeSeries.code === series.code;
            const placed =
              labelPositions.get(series.code) ??
              (isActive ? resolveActiveLabel(series.name, head, center, placedLabelBoxes) : undefined);
            return (
              <RrgSeriesMark
                key={series.code}
                series={series}
                projected={projected}
                isActive={isActive}
                placed={placed}
              />
            );
          })}
          {activeEntry !== undefined && (
            <RrgSeriesOverlay
              series={activeEntry.series}
              projected={activeEntry.projected}
              isFocusVisible={focusVisibleCode === activeEntry.series.code}
              placed={activeOverlayPlaced}
            />
          )}
          {pinnedEntry !== undefined && (
            <circle
              className="mk-rrg-pin-hit"
              data-code={pinnedEntry.series.code}
              cx={pinnedEntry.head.x}
              cy={pinnedEntry.head.y}
              r={11}
              aria-hidden="true"
            />
          )}
        </svg>
      </div>

      <div className="mk-rrg-sidebar">
        <div className="mk-rrg-readout" data-testid="rrg-tooltip" data-quadrant={activeSeries.quadrant}>
          <div className="mk-rrg-readout-head">
            <strong>{activeSeries.name}</strong>
            <span
              className="ui-badge mk-rrg-quad-badge"
              data-quadrant={activeSeries.quadrant}
              data-tone={activeSeries.quadrant === "leading" ? "up" : activeSeries.quadrant === "weakening" ? "warning" : activeSeries.quadrant === "lagging" ? "down" : "neutral"}
            >
              {rrgQuadrantLabel(activeSeries.quadrant)}
            </span>
          </div>
          <dl className="mk-rrg-metrics">
            <div>
              <dt>RS-Ratio</dt>
              <dd className="mk-num">
                {activeLast === undefined ? "—" : formatRrgIndex(activeLast.rsRatio)}
                {ratioDelta !== null && <span className="mk-rrg-delta"> ({ratioDelta > 0 ? "+" : ""}{ratioDelta.toFixed(2)})</span>}
              </dd>
            </div>
            <div>
              <dt>RS-Momentum</dt>
              <dd className="mk-num">
                {activeLast === undefined ? "—" : formatRrgIndex(activeLast.rsMomentum)}
                {momDelta !== null && <span className="mk-rrg-delta"> ({momDelta > 0 ? "+" : ""}{momDelta.toFixed(2)})</span>}
              </dd>
            </div>
            <div>
              <dt>1일 수익률</dt>
              <dd className="mk-num" data-tone={toneOf(activeSeries.changeRate)}>
                {signedRate(activeSeries.changeRate)}
              </dd>
            </div>
            {activeSeries.memberCount > 0 && (
              <div>
                <dt>구성 종목</dt>
                <dd className="mk-num">{formatCount(activeSeries.memberCount)}개</dd>
              </div>
            )}
          </dl>
        </div>

        <div className="mk-rrg-filters" role="group" aria-label="사분면 필터">
          {QUADRANT_FILTERS.map((entry) => {
            const count = quadrantCounts[entry.id];
            const disabled = entry.id !== "all" && count === 0;
            return (
              <button
                key={entry.id}
                type="button"
                className="mk-rrg-filter-btn"
                data-quadrant={entry.id}
                disabled={disabled}
                aria-pressed={!disabled && quadrantFilter === entry.id}
                onClick={() => selectFilter(entry.id)}
              >
                <span>{entry.label}</span>
                <span className="mk-num">{count}</span>
              </button>
            );
          })}
        </div>

        {showTrailLimit && (
          <div className="mk-rrg-trail-ctl">
            <span className="mk-rrg-trail-label">궤적 표시</span>
            <Segmented
              label="궤적 표시"
              mode="pressed"
              size="xs"
              className="mk-rrg-trail-seg"
              value={formatTrailLimit(trailLimit)}
              options={TRAIL_LIMIT_OPTIONS}
              onChange={(next) => setUserTrailLimit(parseTrailLimit(next))}
            />
          </div>
        )}

        <ul
          className="mk-rrg-chips"
          aria-label="궤적 목록"
          onPointerOver={handlePointerOver}
          onPointerOut={handlePointerOut}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onClick={handleClick}
        >
          {plotList.map((series) => {
            const isSelected = activeSeries.code === series.code;
            const inTrail = trailCodes.has(series.code);
            return (
              <li key={series.code}>
                <button
                  type="button"
                  className="mk-rrg-chip"
                  data-code={series.code}
                  data-quadrant={series.quadrant}
                  data-in-trail={inTrail ? "true" : "false"}
                  aria-pressed={effectivePinnedCode === series.code}
                  data-highlighted={isSelected ? "true" : "false"}
                >
                  <i className="mk-rrg-chip-dot" data-quadrant={series.quadrant} aria-hidden="true" />
                  <span className="mk-rrg-chip-name">{series.name}</span>
                  <span className="mk-rrg-chip-quad">{rrgQuadrantLabel(series.quadrant)}</span>
                  <span className="mk-num" data-tone={toneOf(series.changeRate)}>{signedRate(series.changeRate)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}

function RrgContent({
  rrg,
  mode,
  externalPin,
}: {
  rrg: MarketOverviewRrg;
  mode: RrgMode;
  externalPin: RrgPinRequest | null;
}) {
  const list = mode === "themes" ? rrg.themes : rrg.sectors;
  return <RrgPlot key={mode} seriesList={list} externalPin={mode === "sectors" ? externalPin : null} />;
}

export function RrgQuadrantCard({
  scope,
  mode,
  onModeChange,
  externalPin = null,
  enabled,
}: {
  scope: MarketOverviewScope;
  mode: RrgMode;
  onModeChange: (next: RrgMode) => void;
  externalPin?: RrgPinRequest | null;
  enabled: boolean;
}) {
  const query = useMarketPro(scope, { enabled });
  const asOf = query.data?.rrg.status === "ok" ? query.data.rrg.value.asOf : null;

  return (
    <CardShell
      title="순환 지도"
      card="rrg"
      basis={<ScopeBasisBadge scope={scope} />}
      controls={
        <>
          <Segmented label="순환 지도 대상" mode="pressed" size="sm" value={mode} options={RRG_MODES} onChange={onModeChange} />
          {asOf !== null && <span className="mk-card-meta mk-num">{asOf}</span>}
        </>
      }
    >
      <Loaded query={query} label="순환 지도" skeleton={RRG_SKELETON}>
        {(card) => (
          <PartView part={card.rrg} onRetry={() => void query.refetch()}>
            {(rrg) => <RrgContent rrg={rrg} mode={mode} externalPin={externalPin} />}
          </PartView>
        )}
      </Loaded>
    </CardShell>
  );
}
