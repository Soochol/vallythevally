import { type PointerEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { needsStrongInk } from "../../../lib/heat/colors";
import { reducesMotion } from "../../../lib/motion";
import { useElementSize } from "../../heatmap-page/useElementSize";
import { formatEok, signedRate } from "../marketFormat";
import { SECTOR_RATE_RANGE } from "../sectorMap";
import { useInView } from "../useInView";
import { advanceDrops, drawDrops, drawStreams, prepareCanvas, readRiverInks } from "./riverCanvas";
import {
  focusInLayout,
  layoutRiver,
  RIVER_INVESTOR_LABEL,
  sameFocus,
  seedDrops,
  streamAt,
  streamInFocus,
  type InvestorAmounts,
  type RiverBank,
  type RiverBlock,
  type RiverFocus,
  type RiverLayout,
  type RiverSector,
} from "./riverModel";
import { readoutOf } from "./riverStory";
import { type LeadRef, useRiverArrival } from "./useRiverArrival";
import { useThemeName } from "./useThemeName";

const MAX_FRAME_SECONDS = 0.05;
const TALL_BLOCK = 90;
const FILLED_BLOCK = 20;
const LARGE_BANK = 150;
const MEDIUM_BANK = 60;
const LARGE_AMOUNT_LENGTH = 4;
const ENLARGED_SHARPNESS = 1.5;
const BANK_SIDE_LABEL: Record<RiverBank["side"], string> = { sell: "매도", buy: "매수" };

function BankLabel({ bank, layout, dimmed }: { bank: RiverBank; layout: RiverLayout; dimmed: boolean }) {
  const amount = formatEok(Math.round(bank.amountEok));
  const size = bank.height >= LARGE_BANK && amount.length <= LARGE_AMOUNT_LENGTH ? "l" : bank.height >= MEDIUM_BANK ? "m" : "s";
  return (
    <button
      type="button"
      className="rv-bank"
      data-side={bank.side}
      data-investor={bank.investor}
      data-size={size}
      data-dimmed={dimmed}
      style={{ top: bank.top + bank.height / 2, width: layout.columns.labelWidth - 10 }}
    >
      <span>{RIVER_INVESTOR_LABEL[bank.investor]} {BANK_SIDE_LABEL[bank.side]}</span>
      <b className="mk-num">{amount}</b>
    </button>
  );
}

function BlockLabel({ block, layout, dimmed }: { block: RiverBlock; layout: RiverLayout; dimmed: boolean }) {
  const { sector, height, center } = block;
  const shape = height > TALL_BLOCK ? "tall" : height >= FILLED_BLOCK ? "filled" : "thin";
  const { blockLeft, blockRight } = layout.columns;
  return (
    <button
      type="button"
      className="rv-block"
      data-code={sector.code}
      data-shape={shape}
      data-strong={needsStrongInk(sector.changeRate, SECTOR_RATE_RANGE)}
      data-dimmed={dimmed}
      style={{ left: blockLeft, width: blockRight - blockLeft, top: center, height: Math.max(FILLED_BLOCK, height) }}
    >
      <span className="rv-block-tag">
        <span>{sector.name}</span>
        <b className="mk-num">{signedRate(sector.changeRate)}</b>
      </span>
      {shape === "tall" && <small className="mk-num">거래대금 {formatEok(sector.tradeValueEok)}</small>}
    </button>
  );
}

function focusOfElement(target: EventTarget): RiverFocus | null {
  if (!(target instanceof Element)) return null;
  const button = target.closest<HTMLButtonElement>("button");
  if (button === null) return null;
  if (button.dataset.code !== undefined) return { code: button.dataset.code };
  return { investor: button.dataset.investor as RiverBank["investor"], side: button.dataset.side as RiverBank["side"] };
}

export function RiverPlot({ label, sectors, total, leadRef, paused = false }: { label: string; sectors: readonly RiverSector[]; total: InvestorAmounts; leadRef?: LeadRef; paused?: boolean }) {
  const plotRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const streamCanvas = useRef<HTMLCanvasElement>(null);
  const dropCanvas = useRef<HTMLCanvasElement>(null);
  const { w, h } = useElementSize(plotRef);
  const visible = useInView(flowRef, { rootMargin: "0px" }) && !paused;
  const theme = useThemeName();
  const [hovered, setHovered] = useState<RiverFocus | null>(null);
  const [pinned, setPinned] = useState<RiverFocus | null>(null);
  const still = reducesMotion();
  const sharpness = leadRef === undefined ? 1 : ENLARGED_SHARPNESS;
  useRiverArrival(flowRef, leadRef);

  const layout = useMemo(() => layoutRiver(sectors, w, h), [sectors, w, h]);
  const isShown = (candidate: RiverFocus | null) => candidate !== null && layout !== null && focusInLayout(layout, candidate);
  if (pinned !== null && layout !== null && !isShown(pinned)) setPinned(null);
  const focus = isShown(hovered) ? hovered : isShown(pinned) ? pinned : null;
  const latestFocus = useRef(focus);
  latestFocus.current = focus;
  const drops = useMemo(() => (layout === null ? [] : seedDrops(layout, Math.random)), [layout]);

  useLayoutEffect(() => {
    const canvas = streamCanvas.current;
    if (canvas === null || layout === null) return;
    const context = prepareCanvas(canvas, layout.width, layout.height, sharpness);
    if (context !== null) drawStreams(context, layout, focus, readRiverInks(canvas));
  }, [layout, focus, theme, sharpness]);

  useEffect(() => {
    const canvas = dropCanvas.current;
    if (canvas === null || layout === null || !visible) return;
    const context = prepareCanvas(canvas, layout.width, layout.height, sharpness);
    if (context === null) return;
    const inks = readRiverInks(canvas);
    if (still) {
      drawDrops(context, layout, drops, focus, inks);
      return;
    }
    let frame = 0;
    let previous = performance.now();
    const step = (now: number) => {
      advanceDrops(drops, Math.min(MAX_FRAME_SECONDS, Math.max(0, now - previous) / 1000));
      previous = now;
      drawDrops(context, layout, drops, latestFocus.current, inks);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [layout, drops, visible, theme, still, sharpness, still ? focus : null]);

  const focusAt = (event: PointerEvent<HTMLDivElement>): RiverFocus | null => {
    const direct = focusOfElement(event.target);
    if (direct !== null || layout === null) return direct;
    const box = flowRef.current!.getBoundingClientRect();
    const stream = streamAt(layout, ((event.clientX - box.left) * layout.width) / box.width, ((event.clientY - box.top) * layout.height) / box.height);
    return stream === null ? null : { code: stream.block.sector.code, investor: stream.investor, side: stream.side };
  };
  const hover = (next: RiverFocus | null) => setHovered((current) => (sameFocus(current, next) ? current : next));

  return (
    <>
      <div
        ref={plotRef}
        className="rv-plot"
        role="group"
        aria-label={`${label} 투자자와 업종 사이의 순매수 흐름`}
        data-hot={hovered !== null}
        onPointerMove={(event) => hover(focusAt(event))}
        onPointerLeave={() => hover(null)}
        onPointerUp={(event) => {
          const next = focusAt(event);
          setPinned((current) => (sameFocus(current, next) ? null : next));
        }}
        onFocus={(event) => hover(focusOfElement(event.target))}
        onBlur={() => hover(null)}
      >
        <div ref={flowRef} className="rv-flow">
          <canvas ref={streamCanvas} aria-hidden="true" />
          <canvas ref={dropCanvas} aria-hidden="true" />
          {layout?.banks.map((bank) => (
            <BankLabel
              key={`${bank.side}-${bank.investor}`}
              bank={bank}
              layout={layout}
              dimmed={!layout.streams.some((stream) => stream.investor === bank.investor && stream.side === bank.side && streamInFocus(stream, focus))}
            />
          ))}
          {layout?.blocks.map((block) => (
            <BlockLabel key={block.sector.code} block={block} layout={layout} dimmed={!layout.streams.some((stream) => stream.block === block && streamInFocus(stream, focus))} />
          ))}
        </div>
      </div>
      <p className="rv-readout" aria-live="polite" data-testid="river-readout">
        {layout !== null &&
          readoutOf(layout, focus, total).map((part, index) =>
            part.strong ? <b key={index} data-tone={part.tone}>{part.text}</b> : <span key={index}>{part.text}</span>,
          )}
      </p>
    </>
  );
}
