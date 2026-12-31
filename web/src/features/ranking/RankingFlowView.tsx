import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { Ranking } from "../../api/generated/Ranking";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { formatClockMinute } from "../../lib/marketSession";
import { useElementSize } from "../heatmap-page/useElementSize";
import { SymbolMark } from "../list/SymbolMark";
import { prepareCanvas } from "../market-page/river/riverCanvas";
import { useThemeName } from "../market-page/river/useThemeName";
import { drawRankingFlow, readFlowInks } from "./flowCanvas";
import { departedLabels, type FlowFilter, flowPlot, flowStrands, type FlowStrand, flowValueText, nearestFlow, placeX, type RankingFlow } from "./rankingFlow";
import type { RankingActiveRowStore } from "./rankingKeys";
import { RankingRowMenu, type RankingMenuState } from "./RankingRowMenu";

type Picked = Pick<RankingRow, "code" | "name" | "listed">;

interface Props {
  readonly ranking: Ranking;
  readonly rows: readonly RankingRow[];
  readonly flow: RankingFlow;
  readonly spotlight: SymbolCode | null;
  readonly activeRow: RankingActiveRowStore;
  onChoose(row: Picked): void;
}

function useActiveCode(activeRow: RankingActiveRowStore, codes: readonly SymbolCode[]): SymbolCode | null {
  const subscribe = useMemo(() => (listener: () => void) => {
    const stops = codes.map((code) => activeRow.subscribe(code, listener));
    return () => stops.forEach((stop) => stop());
  }, [activeRow, codes]);
  return useSyncExternalStore(subscribe, activeRow.get);
}

export function RankingFlowView({ ranking, rows, flow, spotlight, activeRow, onChoose }: Props) {
  const [filter, setFilter] = useState<FlowFilter>("all");
  const [hover, setHover] = useState<{ readonly code: SymbolCode | null; readonly at: number | null }>({ code: null, at: null });
  const [menu, setMenu] = useState<RankingMenuState | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const plotRef = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const menuFocus = useRef<HTMLElement | null>(null);
  const { w, h } = useElementSize(plotRef);
  const theme = useThemeName();
  const plot = useMemo(() => flowPlot(w, h), [w, h]);
  const { current, departed } = useMemo(() => flowStrands(flow, rows), [flow, rows]);
  const entered = useMemo(() => current.filter((strand) => strand.entered), [current]);
  const drawn = useMemo(() => (filter === "entered" ? entered : filter === "departed" ? departed : current.filter(({ rank }) => rank !== null && rank <= plot.places)), [filter, entered, departed, current, plot.places]);
  const codes = useMemo(() => [...current, ...departed].map(({ code }) => code), [current, departed]);
  const active = useActiveCode(activeRow, codes);
  const strong = useMemo(() => new Set([active, spotlight].flatMap((code) => code ?? [])), [active, spotlight]);
  const pointed = drawn.some(({ code }) => code === hover.code) ? hover.code : null;
  const guide = hover.at;

  useLayoutEffect(() => {
    if (canvas.current === null || w === 0 || h === 0) return;
    const context = prepareCanvas(canvas.current, w, h, 1);
    if (context === null) return;
    drawRankingFlow(context, { plot, strands: drawn, cells: flow.cells, filter, pointed, strong, guide }, readFlowInks(canvas.current));
  }, [w, h, theme, plot, drawn, flow.cells, filter, pointed, strong, guide]);

  const point = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "touch") return;
    const label = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-flow-name]") : null;
    if (label) return setHover({ code: label.dataset.flowName!, at: null });
    const box = event.currentTarget.getBoundingClientRect();
    const share = (event.clientX - box.left - plot.left) / (plot.right - plot.left);
    if (share < 0 || share > 1) return setHover({ code: null, at: null });
    const at = share * (flow.cells - 1);
    setHover({ code: nearestFlow(drawn, plot, at, event.clientY - box.top), at });
  };

  const rowOf = ({ code, name }: FlowStrand): Picked => rows.find((row) => row.code === code) ?? { code, name, listed: true };
  const nameProps = (strand: FlowStrand) => ({
    type: "button" as const,
    "data-flow-name": strand.code,
    "data-active": active === strand.code ? "" : undefined,
    "data-pointed": pointed === strand.code ? "" : undefined,
    "data-dimmed": (pointed !== null && pointed !== strand.code) || !drawn.includes(strand) ? "" : undefined,
    onFocus: () => setHover({ code: strand.code, at: null }),
    onBlur: () => setHover({ code: null, at: null }),
    onClick: () => onChoose(rowOf(strand)),
    onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
      event.preventDefault();
      event.stopPropagation();
      menuFocus.current = event.currentTarget;
      setMenu({ code: strand.code, x: event.clientX, y: event.clientY });
    },
  });
  const clock = (at: number) => formatClockMinute(flow.startMinute + Math.round(at) * flow.cellMinutes);
  const readout = () => {
    if (guide === null) return null;
    const strand = drawn.find(({ code }) => code === pointed);
    const at = Math.round(guide);
    const rank = strand?.line?.ranks[at] ?? 0;
    return strand === undefined || rank === 0 ? clock(guide) : `${clock(guide)} · ${strand.name} ${rank}위 · ${flowValueText(ranking.kind, strand.line!.values[at]!)}`;
  };
  const menuStrand = menu && [...current, ...departed].find(({ code }) => code === menu.code);
  const filters: readonly { readonly id: FlowFilter; readonly label: string }[] = [
    { id: "all", label: "전체" },
    { id: "entered", label: `새로 든 종목 ${entered.length}` },
    { id: "departed", label: `밀려난 종목 ${departed.length}` },
  ];

  return (
    <div ref={root} className="rk-flow" data-testid="ranking-flow">
      <div className="rk-flow-filters" role="group" aria-label="순위 흐름에서 볼 종목">
        {filters.map(({ id, label }) => (
          <button key={id} type="button" aria-pressed={filter === id} title={id === "all" ? undefined : "최근 1시간, 30위 기준"} onClick={() => setFilter(id)}>{label}</button>
        ))}
      </div>
      <div
        ref={plotRef}
        className="rk-flow-plot"
        onPointerMove={point}
        onPointerLeave={() => setHover({ code: null, at: null })}
        onClick={(event) => {
          const strand = event.target === event.currentTarget || event.target === canvas.current ? drawn.find(({ code }) => code === pointed) : undefined;
          if (strand) onChoose(rowOf(strand));
        }}
      >
        <canvas ref={canvas} aria-hidden="true" />
        {current.filter(({ rank }) => rank! <= plot.places).map((strand) => (
          <button key={strand.code} {...nameProps(strand)} className="rk-flow-name" style={{ width: plot.labelWidth, height: plot.step, transform: `translateY(${(strand.rank! - 1) * plot.step}px)` }}>
            <span className="rk-flow-rank">{strand.rank}</span>
            <SymbolMark code={strand.code} name={strand.name} size="option" />
            <span className="rk-flow-label">{strand.name}</span>
          </button>
        ))}
        {filter === "departed" && departedLabels(departed, plot, flow.cells).map(({ strand, x, y }) => (
          <button key={strand.code} {...nameProps(strand)} className="rk-flow-exit" style={{ right: plot.width - x, top: y }}>{strand.name}</button>
        ))}
        {filter !== "all" && drawn.length === 0 && <p className="rk-flow-empty">최근 1시간에 {filter === "entered" ? "새로 든" : "밀려난"} 종목이 없습니다</p>}
      </div>
      <div className="rk-flow-axis">
        {guide === null ? (
          <>
            <span style={{ left: plot.left }}>{clock(0)}</span>
            <span style={{ right: plot.width - plot.right }}>{clock(flow.cells - 1)}</span>
          </>
        ) : (
          <FlowReadout x={placeX(plot, guide, flow.cells)} width={plot.width} text={readout()!} />
        )}
      </div>
      {menu && menuStrand && (
        <RankingRowMenu row={rowOf(menuStrand)} menu={menu} root={root} focusTarget={menuFocus} onClose={() => setMenu((now) => (now === menu ? null : now))} />
      )}
    </div>
  );
}

function FlowReadout({ x, width, text }: { readonly x: number; readonly width: number; readonly text: string }) {
  const pill = useRef<HTMLSpanElement>(null);
  const [half, setHalf] = useState(0);
  useLayoutEffect(() => setHalf((pill.current?.offsetWidth ?? 0) / 2), [text]);
  return <span ref={pill} className="rk-flow-readout" style={{ left: Math.min(Math.max(x, half + 4), Math.max(half + 4, width - half - 4)) }}>{text}</span>;
}
