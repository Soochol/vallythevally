import {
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
import { useMarketPro } from "../../api/marketOverview";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { CardShell, EmptyNote, Loaded, PartView, ScopeBasisBadge } from "./CardPart";
import { formatCount, signedRate, toneOf } from "./marketFormat";
import type { RrgMode } from "./marketUrlState";
import {
  computeRrgBounds,
  formatRrgIndex,
  projectRrgPoint,
  rrgQuadrantCaption,
  rrgQuadrantLabel,
  type Point2D,
} from "./proFormat";
import { RrgSeriesMark, type PlacedLabel } from "./RrgSeriesMark";

const RRG_SKELETON = { shape: "chart", minHeight: "var(--mk-skeleton-rrg)" } as const;
const SVG_W = 760;
const SVG_H = 460;
const PAD_L = 56;
const PAD_R = 26;
const PAD_T = 26;
const PAD_B = 46;

export interface RrgPinRequest {
  code: string;
  seq: number;
}

type QuadrantFilter = "all" | MarketOverviewRrgQuadrant;

const RRG_MODES: readonly SegmentedOption<RrgMode>[] = [
  { value: "themes", label: "테마" },
  { value: "sectors", label: "업종" },
];

const QUADRANT_FILTERS: readonly { id: QuadrantFilter; label: string }[] = [
  { id: "all", label: "전체" },
  { id: "leading", label: "주도" },
  { id: "improving", label: "개선" },
  { id: "weakening", label: "약화" },
  { id: "lagging", label: "소외" },
];

interface LabelBox {
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

function overlaps(a: LabelBox, b: LabelBox): boolean {
  return a.x1 < b.x2 && a.x2 > b.x1 && a.y1 < b.y2 && a.y2 > b.y1;
}

function projectPlotPoint(
  point: { rsRatio: number; rsMomentum: number },
  bounds: ReturnType<typeof computeRrgBounds>,
): Point2D {
  const innerW = SVG_W - PAD_L - PAD_R;
  const innerH = SVG_H - PAD_T - PAD_B;
  const raw = projectRrgPoint(point, bounds, innerW, innerH, 0);
  return { x: PAD_L + raw.x, y: PAD_T + raw.y };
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

const QUADRANT_BADGE_BOXES: readonly LabelBox[] = [
  { x1: PAD_L + 6, x2: PAD_L + 118, y1: PAD_T + 6, y2: PAD_T + 36 },
  { x1: SVG_W - PAD_R - 110, x2: SVG_W - PAD_R - 6, y1: PAD_T + 6, y2: PAD_T + 36 },
  { x1: PAD_L + 6, x2: PAD_L + 110, y1: SVG_H - PAD_B - 36, y2: SVG_H - PAD_B - 6 },
  { x1: SVG_W - PAD_R - 122, x2: SVG_W - PAD_R - 6, y1: SVG_H - PAD_B - 36, y2: SVG_H - PAD_B - 6 },
];

function placeNodeLabels(
  entries: readonly { series: MarketOverviewRrgSeries; head: Point2D }[],
  center: Point2D,
): Map<string, PlacedLabel> {
  const placed: LabelBox[] = [
    ...QUADRANT_BADGE_BOXES,
    { x1: center.x - 19, x2: center.x + 19, y1: center.y - 13, y2: center.y + 13 },
  ];
  const positions = new Map<string, PlacedLabel>();
  const ordered = [...entries].sort(
    (a, b) => Math.abs(b.series.changeRate) - Math.abs(a.series.changeRate),
  );
  for (const entry of ordered) {
    const { series, head } = entry;
    const width = Math.max(44, series.name.length * 11 + 14);
    const candidates: { label: PlacedLabel; box: LabelBox }[] = [
      {
        label: { x: head.x + 12, y: head.y + 4, anchor: "start" },
        box: { x1: head.x + 10, x2: head.x + 10 + width, y1: head.y - 10, y2: head.y + 8 },
      },
      {
        label: { x: head.x - 12, y: head.y + 4, anchor: "end" },
        box: { x1: head.x - 10 - width, x2: head.x - 10, y1: head.y - 10, y2: head.y + 8 },
      },
      {
        label: { x: head.x, y: head.y - 14, anchor: "middle" },
        box: { x1: head.x - width / 2, x2: head.x + width / 2, y1: head.y - 28, y2: head.y - 10 },
      },
      {
        label: { x: head.x, y: head.y + 22, anchor: "middle" },
        box: { x1: head.x - width / 2, x2: head.x + width / 2, y1: head.y + 8, y2: head.y + 26 },
      },
    ];
    for (const candidate of candidates) {
      const { box, label } = candidate;
      const inBounds =
        box.x1 >= PAD_L + 4 &&
        box.x2 <= SVG_W - PAD_R - 4 &&
        box.y1 >= PAD_T + 4 &&
        box.y2 <= SVG_H - PAD_B - 4;
      if (!inBounds) continue;
      if (!placed.some((other) => overlaps(box, other))) {
        placed.push(box);
        positions.set(series.code, label);
        break;
      }
    }
  }
  return positions;
}

function RrgPlot({
  seriesList,
  externalPin,
}: {
  seriesList: readonly MarketOverviewRrgSeries[];
  externalPin: RrgPinRequest | null;
}) {
  const [hoveredCode, setHoveredCode] = useState<string | null>(null);
  const [localPin, setLocalPin] = useState<{ code: string | null; afterSeq: number }>({ code: null, afterSeq: 0 });
  const [localFilter, setLocalFilter] = useState<{ value: QuadrantFilter; afterSeq: number }>({ value: "all", afterSeq: 0 });

  const extSeq = externalPin?.seq ?? 0;
  const hasExternalMatch =
    externalPin !== null && seriesList.some((series) => series.code === externalPin.code);
  const pinnedCode =
    hasExternalMatch && extSeq > localPin.afterSeq ? externalPin.code : localPin.code;
  const quadrantFilter: QuadrantFilter =
    hasExternalMatch && extSeq > localFilter.afterSeq ? "all" : localFilter.value;

  const plotList = useMemo(() => {
    if (quadrantFilter === "all") return seriesList;
    const visible = seriesList.filter((series) => series.quadrant === quadrantFilter);
    return visible.length > 0 ? visible : seriesList;
  }, [seriesList, quadrantFilter]);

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

  const labelPositions = useMemo(
    () => placeNodeLabels(projectedEntries, center),
    [projectedEntries, center],
  );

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
    if (code !== null) setHoveredCode(code);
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
    }
  }, []);

  const handleClick = useCallback(
    (event: MouseEvent<SVGSVGElement | HTMLUListElement>) => {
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

  if (seriesList.length === 0) return <EmptyNote>표시할 RRG 궤적 자료가 없습니다</EmptyNote>;

  const activeCode = hoveredCode ?? pinnedCode;
  const activeSeries = plotList.find((series) => series.code === activeCode) ?? plotList[0]!;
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

  return (
    <div className="mk-rrg-layout">
      <div className="mk-rrg-plot-wrap">
        <svg
          className="mk-rrg-svg"
          viewBox={`0 0 ${SVG_W} ${SVG_H}`}
          data-has-active={activeCode !== null ? "true" : "false"}
          role="img"
          aria-label={`로테이션 RRG 4분면 그래프 ${plotList.length}개 궤적`}
          onPointerOver={handlePointerOver}
          onPointerOut={handlePointerOut}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onClick={handleClick}
          onKeyDown={handleSvgKeyDown}
        >
          <rect className="mk-rrg-bg" data-quadrant="improving" x={PAD_L} y={PAD_T} width={center.x - PAD_L} height={center.y - PAD_T} />
          <rect className="mk-rrg-bg" data-quadrant="leading" x={center.x} y={PAD_T} width={SVG_W - PAD_R - center.x} height={center.y - PAD_T} />
          <rect className="mk-rrg-bg" data-quadrant="lagging" x={PAD_L} y={center.y} width={center.x - PAD_L} height={SVG_H - PAD_B - center.y} />
          <rect className="mk-rrg-bg" data-quadrant="weakening" x={center.x} y={center.y} width={SVG_W - PAD_R - center.x} height={SVG_H - PAD_B - center.y} />

          {xTicks.map((tick) => {
            const x = projectPlotPoint({ rsRatio: tick, rsMomentum: 100 }, bounds).x;
            return (
              <g key={`xt-${tick}`}>
                {tick !== 100 && <line className="mk-rrg-grid" x1={x} y1={PAD_T} x2={x} y2={SVG_H - PAD_B} />}
                <text className="mk-rrg-tick mk-num" data-base={tick === 100 ? "true" : undefined} x={x} y={SVG_H - PAD_B + 16} textAnchor="middle">
                  {tick}
                </text>
              </g>
            );
          })}
          {yTicks.map((tick) => {
            const y = projectPlotPoint({ rsRatio: 100, rsMomentum: tick }, bounds).y;
            return (
              <g key={`yt-${tick}`}>
                {tick !== 100 && <line className="mk-rrg-grid" x1={PAD_L} y1={y} x2={SVG_W - PAD_R} y2={y} />}
                <text className="mk-rrg-tick mk-num" data-base={tick === 100 ? "true" : undefined} x={PAD_L - 10} y={y + 4} textAnchor="end">
                  {tick}
                </text>
              </g>
            );
          })}

          <rect className="mk-rrg-frame" x={PAD_L} y={PAD_T} width={SVG_W - PAD_L - PAD_R} height={SVG_H - PAD_T - PAD_B} />
          <line className="mk-rrg-axis" x1={center.x} y1={PAD_T} x2={center.x} y2={SVG_H - PAD_B} />
          <line className="mk-rrg-axis" x1={PAD_L} y1={center.y} x2={SVG_W - PAD_R} y2={center.y} />

          <g className="mk-rrg-origin" aria-hidden="true">
            <rect x={center.x - 15} y={center.y - 9} width={30} height={18} rx={2} />
            <text className="mk-num" x={center.x} y={center.y + 4} textAnchor="middle">100</text>
          </g>

          <g className="mk-rrg-quad-pill" data-quadrant="improving">
            <rect x={PAD_L + 10} y={PAD_T + 10} width={104} height={22} rx={2} />
            <text className="mk-rrg-quad-text" data-quadrant="improving" x={PAD_L + 62} y={PAD_T + 25} textAnchor="middle">개선 Improving</text>
          </g>
          <g className="mk-rrg-quad-pill" data-quadrant="leading">
            <rect x={SVG_W - PAD_R - 106} y={PAD_T + 10} width={96} height={22} rx={2} />
            <text className="mk-rrg-quad-text" data-quadrant="leading" x={SVG_W - PAD_R - 58} y={PAD_T + 25} textAnchor="middle">주도 Leading</text>
          </g>
          <g className="mk-rrg-quad-pill" data-quadrant="lagging">
            <rect x={PAD_L + 10} y={SVG_H - PAD_B - 32} width={96} height={22} rx={2} />
            <text className="mk-rrg-quad-text" data-quadrant="lagging" x={PAD_L + 58} y={SVG_H - PAD_B - 17} textAnchor="middle">소외 Lagging</text>
          </g>
          <g className="mk-rrg-quad-pill" data-quadrant="weakening">
            <rect x={SVG_W - PAD_R - 118} y={SVG_H - PAD_B - 32} width={108} height={22} rx={2} />
            <text className="mk-rrg-quad-text" data-quadrant="weakening" x={SVG_W - PAD_R - 64} y={SVG_H - PAD_B - 17} textAnchor="middle">약화 Weakening</text>
          </g>

          <text className="mk-rrg-axis-caption" x={(PAD_L + SVG_W - PAD_R) / 2} y={SVG_H - 10} textAnchor="middle">RS-Ratio (상대강도 · 100 기준)</text>
          <text className="mk-rrg-axis-caption" x={16} y={(PAD_T + SVG_H - PAD_B) / 2} textAnchor="middle" transform={`rotate(-90 16 ${(PAD_T + SVG_H - PAD_B) / 2})`}>RS-Momentum</text>

          {projectedEntries.map(({ series, projected }) => (
            <RrgSeriesMark
              key={series.code}
              series={series}
              projected={projected}
              isActive={activeSeries.code === series.code}
              placed={labelPositions.get(series.code)}
            />
          ))}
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
              {rrgQuadrantCaption(activeSeries.quadrant)}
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
            const count =
              entry.id === "all"
                ? seriesList.length
                : seriesList.filter((series) => series.quadrant === entry.id).length;
            return (
              <button
                key={entry.id}
                type="button"
                className="mk-rrg-filter-btn"
                data-quadrant={entry.id}
                aria-pressed={quadrantFilter === entry.id}
                onClick={() => selectFilter(entry.id)}
              >
                <span>{entry.label}</span>
                <span className="mk-num">{count}</span>
              </button>
            );
          })}
        </div>

        <ul
          className="mk-rrg-chips"
          aria-label="RRG 궤적 목록"
          onPointerOver={handlePointerOver}
          onPointerOut={handlePointerOut}
          onFocus={handleFocus}
          onBlur={handleBlur}
          onClick={handleClick}
        >
          {plotList.map((series) => {
            const isSelected = activeSeries.code === series.code;
            return (
              <li key={series.code}>
                <button
                  type="button"
                  className="mk-rrg-chip"
                  data-code={series.code}
                  data-quadrant={series.quadrant}
                  aria-pressed={pinnedCode === series.code}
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
      title="로테이션 RRG"
      card="rrg"
      basis={<ScopeBasisBadge scope={scope} />}
      controls={
        <>
          <Segmented label="RRG 대상" mode="pressed" size="sm" value={mode} options={RRG_MODES} onChange={onModeChange} />
          {asOf !== null && <span className="mk-card-meta mk-num">{asOf}</span>}
        </>
      }
    >
      <Loaded query={query} label="로테이션 RRG" skeleton={RRG_SKELETON}>
        {(card) => (
          <PartView part={card.rrg} onRetry={() => void query.refetch()}>
            {(rrg) => <RrgContent rrg={rrg} mode={mode} externalPin={externalPin} />}
          </PartView>
        )}
      </Loaded>
    </CardShell>
  );
}
