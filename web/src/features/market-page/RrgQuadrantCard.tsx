import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import type { MarketOverviewRrg } from "../../api/generated/MarketOverviewRrg";
import type { MarketOverviewRrgSeries } from "../../api/generated/MarketOverviewRrgSeries";
import { useMarketPro } from "../../session/marketOverview";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { CardShell, EmptyNote, Loaded, PartView } from "./CardPart";
import type { RrgMode } from "./marketUrlState";
import { computeRrgBounds, projectRrgPoint, type Point2D } from "./proFormat";
import {
  RRG_PAD_B,
  RRG_PAD_L,
  RRG_PAD_R,
  RRG_PAD_T,
  RRG_SVG_H,
  RRG_SVG_W,
  groupAndSortRrgSeries,
  labelBoxOf,
  placeNodeLabels,
  resolveActiveLabel,
  resolveActiveTrailCodes,
  rrgAxisTicks,
  toggleSort,
  toggleTrailSelection,
  trailSlotMap,
  type LabelBox,
  type RrgSelection,
  type RrgSort,
  type RrgSortKey,
} from "./rrgPlotModel";
import { RrgPlotSvg, type RrgRestDot, type RrgTrailEntry } from "./RrgPlotSvg";
import { RrgSidebar, type QuadrantFilter } from "./RrgSidebar";

const RRG_SKELETON = { shape: "chart", minHeight: "var(--mk-skeleton-rrg)" } as const;

export interface RrgPinRequest {
  readonly code: string;
  readonly seq: number;
}

const RRG_MODES: readonly SegmentedOption<RrgMode>[] = [
  { value: "themes", label: "테마" },
  { value: "sectors", label: "업종" },
];

function projectPlotPoint(
  point: { rsRatio: number; rsMomentum: number },
  bounds: ReturnType<typeof computeRrgBounds>,
): Point2D {
  const innerW = RRG_SVG_W - RRG_PAD_L - RRG_PAD_R;
  const innerH = RRG_SVG_H - RRG_PAD_T - RRG_PAD_B;
  const raw = projectRrgPoint(point, bounds, innerW, innerH, 0);
  return { x: RRG_PAD_L + raw.x, y: RRG_PAD_T + raw.y };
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
  const svgRef = useRef<SVGSVGElement | null>(null);
  const pendingFocusCodeRef = useRef<string | null>(null);
  const [hoveredCode, setHoveredCode] = useState<string | null>(null);
  const [localSelection, setLocalSelection] = useState<{ selection: RrgSelection; afterSeq: number }>({
    selection: { kind: "default" },
    afterSeq: 0,
  });
  const [localFilter, setLocalFilter] = useState<{ value: QuadrantFilter; afterSeq: number }>({
    value: "all",
    afterSeq: 0,
  });
  const [sort, setSort] = useState<RrgSort>({ key: "changeRate", dir: "descending" });

  const plottableList = useMemo(
    () => seriesList.filter((series) => series.points.length > 0),
    [seriesList],
  );

  const extSeq = externalPin?.seq ?? 0;
  const hasExternalMatch =
    externalPin !== null && plottableList.some((series) => series.code === externalPin.code);
  const effectiveSelection: RrgSelection =
    hasExternalMatch && extSeq > localSelection.afterSeq
      ? { kind: "custom", codes: [externalPin.code] }
      : localSelection.selection;
  const rawQuadrantFilter: QuadrantFilter =
    hasExternalMatch && extSeq > localFilter.afterSeq ? "all" : localFilter.value;

  const quadrantCounts = useMemo(() => {
    const counts: Record<QuadrantFilter, number> = {
      all: plottableList.length,
      leading: 0,
      improving: 0,
      weakening: 0,
      lagging: 0,
    };
    for (const series of plottableList) counts[series.quadrant] += 1;
    return counts;
  }, [plottableList]);

  const quadrantFilter: QuadrantFilter =
    rawQuadrantFilter !== "all" && quadrantCounts[rawQuadrantFilter] === 0
      ? "all"
      : rawQuadrantFilter;

  const plotList = useMemo(() => {
    if (quadrantFilter === "all") return plottableList;
    return plottableList.filter((series) => series.quadrant === quadrantFilter);
  }, [plottableList, quadrantFilter]);

  const activeTrailCodes = useMemo(
    () => resolveActiveTrailCodes(effectiveSelection, plotList),
    [effectiveSelection, plotList],
  );

  const slotByCode = useMemo(() => trailSlotMap(activeTrailCodes), [activeTrailCodes]);

  const trailSeriesList = useMemo(() => {
    const byCode = new Map(plotList.map((series) => [series.code, series]));
    return activeTrailCodes
      .map((code) => byCode.get(code))
      .filter((series): series is MarketOverviewRrgSeries => series !== undefined);
  }, [plotList, activeTrailCodes]);

  const effectiveHoveredCode = useMemo(
    () =>
      hoveredCode !== null && plotList.some((series) => series.code === hoveredCode)
        ? hoveredCode
        : null,
    [plotList, hoveredCode],
  );

  const bounds = useMemo(
    () => computeRrgBounds(plotList, trailSeriesList),
    [plotList, trailSeriesList],
  );
  const projectPoint = useCallback(
    (point: { rsRatio: number; rsMomentum: number }) => projectPlotPoint(point, bounds),
    [bounds],
  );
  const center = useMemo(() => projectPoint({ rsRatio: 100, rsMomentum: 100 }), [projectPoint]);
  const xTicks = useMemo(() => rrgAxisTicks(bounds.minX, bounds.maxX), [bounds]);
  const yTicks = useMemo(() => rrgAxisTicks(bounds.minY, bounds.maxY), [bounds]);

  const projectedEntries = useMemo<readonly RrgTrailEntry[]>(
    () =>
      plotList.flatMap((series) => {
        const projected = series.points.map((point) => projectPoint(point));
        const head = projected.at(-1);
        return head === undefined ? [] : [{ series, projected, head }];
      }),
    [plotList, projectPoint],
  );

  const { trailEntries, restDots } = useMemo(() => {
    const entryByCode = new Map(projectedEntries.map((entry) => [entry.series.code, entry]));
    const trails: RrgTrailEntry[] = [];
    for (const code of activeTrailCodes) {
      const entry = entryByCode.get(code);
      if (entry !== undefined) trails.push(entry);
    }
    const rest: RrgRestDot[] = [];
    for (const entry of projectedEntries) {
      if (slotByCode.has(entry.series.code)) continue;
      rest.push({
        code: entry.series.code,
        name: entry.series.name,
        quadrant: entry.series.quadrant,
        changeRate: entry.series.changeRate,
        cx: entry.head.x,
        cy: entry.head.y,
      });
    }
    return { trailEntries: trails, restDots: rest };
  }, [projectedEntries, activeTrailCodes, slotByCode]);

  const labelPositions = useMemo(() => placeNodeLabels(trailEntries), [trailEntries]);

  const hoveredRestLabel = useMemo(() => {
    if (effectiveHoveredCode === null || slotByCode.has(effectiveHoveredCode)) return null;
    const entry = projectedEntries.find((candidate) => candidate.series.code === effectiveHoveredCode);
    if (entry === undefined) return null;
    const occupied: LabelBox[] = [];
    for (const trail of trailEntries) {
      const placed = labelPositions.get(trail.series.code);
      if (placed !== undefined) occupied.push(labelBoxOf(placed, trail.series.name));
    }
    const placed = resolveActiveLabel(entry.series.name, entry.head, occupied);
    return { code: entry.series.code, name: entry.series.name, placed };
  }, [effectiveHoveredCode, slotByCode, projectedEntries, trailEntries, labelPositions]);

  const groups = useMemo(() => groupAndSortRrgSeries(plotList, sort), [plotList, sort]);

  useEffect(() => {
    const code = pendingFocusCodeRef.current;
    if (code === null) return;
    pendingFocusCodeRef.current = null;
    const target = Array.from(
      svgRef.current?.querySelectorAll<SVGElement>(".mk-rrg-series, .mk-rrg-rest") ?? [],
    ).find((node) => node.getAttribute("data-code") === code);
    target?.focus({ preventScroll: true });
  }, [activeTrailCodes]);

  const visibleCodes = useMemo(() => new Set(plotList.map((series) => series.code)), [plotList]);

  const toggleTrail = useCallback(
    (code: string) => {
      setLocalSelection((current) => {
        const base: RrgSelection =
          hasExternalMatch && extSeq > current.afterSeq
            ? { kind: "custom", codes: [externalPin!.code] }
            : current.selection;
        return { selection: toggleTrailSelection(base, code, visibleCodes), afterSeq: extSeq };
      });
    },
    [extSeq, externalPin, hasExternalMatch, visibleCodes],
  );

  const selectFilter = useCallback(
    (next: QuadrantFilter) => {
      if (next !== "all" && quadrantCounts[next] === 0) return;
      setLocalFilter({ value: next, afterSeq: extSeq });
    },
    [extSeq, quadrantCounts],
  );

  const handleSort = useCallback((key: RrgSortKey) => {
    setSort((current) => toggleSort(current, key));
  }, []);

  const handlePointerOver = useCallback((event: PointerEvent<SVGSVGElement | HTMLDivElement>) => {
    const code = codeFromTarget(event.target);
    if (code !== null) setHoveredCode(code);
  }, []);

  const handlePointerOut = useCallback((event: PointerEvent<SVGSVGElement | HTMLDivElement>) => {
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

  const handleFocus = useCallback((event: FocusEvent<SVGSVGElement | HTMLDivElement>) => {
    if (!(event.target instanceof Element) || !event.target.matches(":focus-visible")) return;
    const code = codeFromTarget(event.target);
    if (code !== null) setHoveredCode(code);
  }, []);

  const handleBlur = useCallback((event: FocusEvent<SVGSVGElement | HTMLDivElement>) => {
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

  const handleSvgClick = useCallback(
    (event: MouseEvent<SVGSVGElement>) => {
      const code = codeFromTarget(event.target);
      if (code !== null) toggleTrail(code);
    },
    [toggleTrail],
  );

  const handleSvgKeyDown = useCallback(
    (event: KeyboardEvent<SVGSVGElement>) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const code = codeFromTarget(event.target);
      if (code === null) return;
      event.preventDefault();
      pendingFocusCodeRef.current = code;
      toggleTrail(code);
    },
    [toggleTrail],
  );

  if (plottableList.length === 0) {
    return <EmptyNote>표시할 궤적 자료가 없습니다</EmptyNote>;
  }

  return (
    <div className="mk-rrg-layout">
      <RrgPlotSvg
        svgRef={svgRef}
        plotCount={plotList.length}
        center={center}
        xTicks={xTicks}
        yTicks={yTicks}
        projectPoint={projectPoint}
        restDots={restDots}
        trailEntries={trailEntries}
        slotByCode={slotByCode}
        labelPositions={labelPositions}
        hoveredCode={effectiveHoveredCode}
        hoveredRestLabel={hoveredRestLabel}
        onPointerOver={handlePointerOver}
        onPointerOut={handlePointerOut}
        onFocus={handleFocus}
        onBlur={handleBlur}
        onClick={handleSvgClick}
        onKeyDown={handleSvgKeyDown}
      />
      <RrgSidebar
        quadrantCounts={quadrantCounts}
        quadrantFilter={quadrantFilter}
        onSelectFilter={selectFilter}
        sort={sort}
        onSort={handleSort}
        groups={groups}
        slotByCode={slotByCode}
        hoveredCode={effectiveHoveredCode}
        selectionKind={effectiveSelection.kind}
        activeCount={activeTrailCodes.length}
        onToggleTrail={toggleTrail}
        onPointerOver={handlePointerOver}
        onPointerOut={handlePointerOut}
        onFocus={handleFocus}
        onBlur={handleBlur}
      />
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
  mode,
  onModeChange,
  externalPin = null,
  enabled,
}: {
  mode: RrgMode;
  onModeChange: (next: RrgMode) => void;
  externalPin?: RrgPinRequest | null;
  enabled: boolean;
}) {
  const query = useMarketPro("all", { enabled });
  const asOf = query.data?.rrg.status === "ok" ? query.data.rrg.value.asOf : null;

  return (
    <CardShell
      title="순환 지도"
      card="rrg"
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
