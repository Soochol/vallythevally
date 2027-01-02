import { type CSSProperties, type PointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { reducesMotion } from "../../../lib/motion";
import { useElementSize } from "../../heatmap-page/useElementSize";
import { prepareCanvas } from "../../market-page/river/riverCanvas";
import { useThemeName } from "../../market-page/river/useThemeName";
import { useInView } from "../../market-page/useInView";
import { usePointerTip } from "../../overlay/usePointerTip";
import { formatFlowWon } from "../etfModel";
import { plainWon } from "./etfText";
import { type RiverBranch, type RiverTarget, SIDE_NAME } from "./moneyRiver";
import { eased, LABEL_ABOVE_BELOW, layoutMoneyRiver, linksThrough, mixLayouts, type PlacedNode, RIVER_HEIGHT, type RiverLayout, seedRiverDrops } from "./riverLayout";
import { RiverTip, shareText } from "./RiverTip";
import type { FlowSource } from "./riverTipModel";
import { isBusy, timesText, type UsualFlows } from "./usualFlow";
import { flowDrops, paintDrops, paintStreams, readMoneyInks } from "./riverPaint";

const MIX_MS = 520;
const MAX_FRAME_SECONDS = 0.05;
const SMALLEST_LABEL = 24;
const TWO_LINE_NODE = 64;
const LARGE_TOTAL = 90;
const TOTAL_GAP = 14;
const STOCK_GAP = 12;
const HEAVY_TRADED_SHARE = 0.02;
const SMALLEST_TRADED_SHARE = 0.0005;

const OPENS: Readonly<Record<RiverTarget["kind"], string>> = { theme: "이 묶음만 보기", fund: "ETF 보기", stock: "종목 보기" };

function labelShape({ column, height }: PlacedNode): "large" | "row" | "two" | "above" {
  if (column === 0) return height > LARGE_TOTAL ? "large" : "row";
  if (column === 3) return "row";
  return height > TWO_LINE_NODE ? "two" : height >= LABEL_ABOVE_BELOW ? "row" : "above";
}

function labelPlace({ column, top, height }: PlacedNode, { columns, width }: RiverLayout): CSSProperties {
  const { left, right } = columns[column];
  if (column !== 0 && column !== 3 && height < LABEL_ABOVE_BELOW) return { top: top - LABEL_ABOVE_BELOW, height: height + LABEL_ABOVE_BELOW, left, width: right - left };
  const labelHeight = Math.max(SMALLEST_LABEL, height);
  const vertical = { top: top + (height - labelHeight) / 2, height: labelHeight };
  if (column === 0) return { ...vertical, left: 0, width: right, paddingRight: right - left + TOTAL_GAP };
  if (column === 3) return { ...vertical, left, width: width - left, paddingLeft: right - left + STOCK_GAP };
  return { ...vertical, left, width: right - left };
}

function useRiverPaint(layout: RiverLayout | null, busy: ReadonlySet<string> | null, lit: ReadonlySet<string> | null, litNodes: ReadonlySet<string> | null, visible: boolean) {
  const streams = useRef<HTMLCanvasElement>(null);
  const drops = useRef<HTMLCanvasElement>(null);
  const shown = useRef<RiverLayout | null>(null);
  const settled = useRef<RiverLayout | null>(null);
  const latest = useRef({ busy, lit, litNodes });
  latest.current = { busy, lit, litNodes };
  const theme = useThemeName();
  const still = reducesMotion();
  const seeded = useMemo(() => (layout === null ? [] : seedRiverDrops(layout, Math.random)), [layout]);

  useLayoutEffect(() => {
    const canvas = streams.current;
    if (canvas === null || layout === null) return;
    const before = shown.current;
    if (before !== null && before !== layout && before.width === layout.width && !still && visible) return;
    const context = prepareCanvas(canvas, layout.width, layout.height, 1);
    if (context === null) return;
    paintStreams(context, layout, busy, lit, litNodes, readMoneyInks(canvas));
    shown.current = layout;
    settled.current = layout;
  }, [layout, busy, lit, litNodes, theme, still, visible]);

  useEffect(() => {
    if (layout === null || !visible || streams.current === null || drops.current === null) return;
    const inks = readMoneyInks(streams.current);
    const dropContext = prepareCanvas(drops.current, layout.width, layout.height, 1);
    if (dropContext === null) return;
    if (still) {
      paintDrops(dropContext, layout, seeded, latest.current.lit, inks);
      return;
    }
    const before = settled.current === layout ? null : shown.current;
    const streamContext = streams.current.getContext("2d");
    const startedAt = performance.now();
    let previous = startedAt;
    let frame = 0;
    const step = (now: number) => {
      if (before !== null && streamContext !== null && settled.current !== layout) {
        const share = Math.max(0, Math.min(1, (now - startedAt) / MIX_MS));
        const mixed = share === 1 ? layout : mixLayouts(before, layout, eased(share));
        paintStreams(streamContext, mixed, latest.current.busy, latest.current.lit, latest.current.litNodes, inks);
        shown.current = mixed;
        if (share === 1) settled.current = layout;
      } else {
        flowDrops(seeded, Math.min(MAX_FRAME_SECONDS, Math.max(0, now - previous) / 1000));
        paintDrops(dropContext, layout, seeded, latest.current.lit, inks);
      }
      previous = now;
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [layout, seeded, visible, theme, still, still ? lit : null]);

  return { streams, drops };
}

export function MoneyRiver({ branches, usual, spanDays, source, themeOpen, onOpen }: { branches: readonly RiverBranch[]; usual: UsualFlows; spanDays: number; source: FlowSource; themeOpen: boolean; onOpen: (target: RiverTarget, trigger: HTMLElement) => void }) {
  const plot = useRef<HTMLDivElement>(null);
  const { w: width } = useElementSize(plot);
  const visible = useInView(plot, { rootMargin: "0px" });
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const { tip, showTip, hideTip } = usePointerTip();
  const layout = useMemo(() => (width === 0 ? null : layoutMoneyRiver(branches, width)), [branches, width]);
  const focusId = hoveredId !== null && layout?.nodes.has(hoveredId) === true ? hoveredId : null;
  const lit = useMemo(() => (layout === null || focusId === null ? null : linksThrough(layout, focusId)), [layout, focusId]);
  const litNodes = useMemo(() => {
    if (layout === null || lit === null || focusId === null) return null;
    return new Set([focusId, ...[...lit].flatMap((id) => [layout.links.get(id)!.from, layout.links.get(id)!.to])]);
  }, [layout, lit, focusId]);
  const busy = useMemo(() => (usual.size === 0 ? null : new Set(branches.flatMap((branch) => branch.nodes).filter((node) => !node.rest && isBusy(usual.get(node.id))).map((node) => node.id))), [branches, usual]);
  const { streams, drops } = useRiverPaint(layout, busy, lit, litNodes, visible);
  const leave = () => {
    setHoveredId(null);
    hideTip();
  };

  return (
    <div ref={plot} className="eb-river" style={{ height: RIVER_HEIGHT }} role="group" aria-label="투자자 돈이 묶음과 ETF를 거쳐 종목에 닿은 흐름">
      <canvas ref={streams} aria-hidden="true" />
      <canvas ref={drops} aria-hidden="true" />
      <div className="eb-river-unit" aria-hidden="true"><small>하루 거래대금의</small><small>ETF 돈 {spanDays}일치</small></div>
      {layout !== null && [...layout.nodes.values()].map((node) => {
        const target = node.target?.kind === "theme" && themeOpen ? null : node.target;
        const shared = {
          className: "eb-river-node",
          "data-column": node.column,
          "data-shape": labelShape(node),
          "data-side": node.side,
          "data-dimmed": litNodes !== null && !litNodes.has(node.id),
          style: labelPlace(node, layout),
          onPointerEnter: () => setHoveredId(node.id),
          onPointerMove: (event: PointerEvent) => showTip(event, `${node.id}/${source.span.to}/${node.won}/${usual.get(node.id)?.won ?? ""}`, () => <RiverTip source={source} node={node} layout={layout} usual={usual.get(node.id)} spanDays={spanDays} />),
          onPointerLeave: leave,
        };
        const times = node.column === 1 && busy?.has(node.id) === true ? timesText(usual.get(node.id)!.times) : null;
        const share = node.tradedShare !== null && node.tradedShare >= SMALLEST_TRADED_SHARE ? node.tradedShare : null;
        const text = <><span>{node.name}</span>{times !== null && <em>{times}</em>}{share !== null && <em data-heavy={share >= HEAVY_TRADED_SHARE}>{shareText(share)}</em>}<b>{formatFlowWon(Math.abs(node.won), false)}</b></>;
        if (target === null) return <div key={node.id} {...shared}>{text}</div>;
        const label = `${node.name}, ${SIDE_NAME[node.side]} ${plainWon(node.won)}${times === null ? "" : `, 평소의 ${times}`}${share === null ? "" : `, 평소 하루 거래대금의 ${shareText(share)}`}, ${OPENS[target.kind]}`;
        return (
          <button
            key={node.id}
            type="button"
            {...shared}
            aria-label={label}
            onFocus={() => setHoveredId(node.id)}
            onBlur={leave}
            onClick={(event) => {
              leave();
              onOpen(target, event.currentTarget);
            }}
          >
            {text}
          </button>
        );
      })}
      {tip}
    </div>
  );
}
