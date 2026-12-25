import { Fragment, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { Market } from "../../api/generated/Market";
import { needsStrongInk } from "../../lib/heat/colors";
import { partner, subject } from "../../lib/josa";
import { reducesMotion } from "../../lib/motion";
import { useMarketIndex, useMarketSectors } from "../../session/marketOverview";
import { useElementSize } from "../heatmap-page/useElementSize";
import { formatEok, signedRate } from "../market-page/marketFormat";
import { advanceDrops, type DropCover, drawDrops, drawStreams, prepareCanvas, readRiverInks } from "../market-page/river/riverCanvas";
import {
  type InvestorAmounts,
  layoutRiver,
  RIVER_INVESTOR_LABEL,
  type RiverBank,
  type RiverBlock,
  type RiverSector,
  type RiverShape,
  riverSectorsOf,
  seedDrops,
  withOther,
} from "../market-page/river/riverModel";
import { headlineOf } from "../market-page/river/riverStory";
import { useThemeName } from "../market-page/river/useThemeName";
import { SECTOR_RATE_RANGE } from "../market-page/sectorMap";
import { useInView } from "../market-page/useInView";
import { Skeleton } from "../phone-ui";
import "./phoneRiver.css";

const BANK_SLOT = 88;
const BANK_SLOTS_PER_ROW = 4.6;
const uprightShape = (width: number): RiverShape => ({
  labelWidth: 0,
  bankWidth: 8,
  blockWidth: 92,
  blockMinSlot: 30,
  bankMinSlot: Math.min(BANK_SLOT, width / BANK_SLOTS_PER_ROW),
});
const WIDE_BLOCK = 74;
const DROP_THINNING = 4;
const LABEL_REACH = 36;
const MAX_FRAME_SECONDS = 0.05;
const NO_SECTORS: readonly RiverSector[] = [];

const underLabel: DropCover = (layout, _drop, x) => Math.abs(x - layout.width / 2) < LABEL_REACH;

function uprightContext(canvas: HTMLCanvasElement, width: number, height: number): CanvasRenderingContext2D | null {
  const context = prepareCanvas(canvas, width, height, 1);
  context?.transform(0, 1, 1, 0, 0, 0);
  return context;
}

function BankLabel({ bank }: { readonly bank: RiverBank }) {
  return (
    <span className="ph-river-bank" data-side={bank.side} style={{ left: bank.top + bank.height / 2 }}>
      <span>{RIVER_INVESTOR_LABEL[bank.investor]}</span>
      <b className="num">{formatEok(Math.round(bank.amountEok))}</b>
    </span>
  );
}

function BlockLabel({ block }: { readonly block: RiverBlock }) {
  const { sector, center, height } = block;
  const wide = height >= WIDE_BLOCK;
  return (
    <span
      className="ph-river-block"
      data-shape={wide ? "wide" : "narrow"}
      data-strong={needsStrongInk(sector.changeRate, SECTOR_RATE_RANGE)}
      style={{ left: center, maxWidth: wide ? height : undefined }}
    >
      <span>{sector.members.length > 0 ? "그 밖" : wide ? sector.name : sector.name.split("/")[0]}</span>
      {wide && <b className="num">{signedRate(sector.changeRate)}</b>}
    </span>
  );
}

function UprightRiver({ sectors, live }: { readonly sectors: readonly RiverSector[]; readonly live: boolean }) {
  const plotRef = useRef<HTMLDivElement>(null);
  const streamCanvas = useRef<HTMLCanvasElement>(null);
  const dropCanvas = useRef<HTMLCanvasElement>(null);
  const { w, h } = useElementSize(plotRef);
  const visible = useInView(plotRef, { rootMargin: "0px" });
  const theme = useThemeName();
  const still = reducesMotion();
  const layout = useMemo(() => layoutRiver(sectors, h, w, uprightShape(w)), [sectors, w, h]);
  const drops = useMemo(() => (layout === null ? [] : seedDrops(layout, Math.random).filter((_, index) => index % DROP_THINNING === 0)), [layout]);

  useLayoutEffect(() => {
    const canvas = streamCanvas.current;
    if (canvas === null || layout === null) return;
    const context = uprightContext(canvas, w, h);
    if (context !== null) drawStreams(context, layout, null, readRiverInks(canvas));
  }, [layout, w, h, theme]);

  useEffect(() => {
    const canvas = dropCanvas.current;
    if (canvas === null || layout === null || !visible || !live) return;
    const context = uprightContext(canvas, w, h);
    if (context === null) return;
    const inks = readRiverInks(canvas);
    if (still) {
      drawDrops(context, layout, drops, null, inks, underLabel);
      return;
    }
    let frame = 0;
    let previous = performance.now();
    const step = (now: number) => {
      advanceDrops(drops, Math.min(MAX_FRAME_SECONDS, Math.max(0, now - previous) / 1000));
      previous = now;
      drawDrops(context, layout, drops, null, inks, underLabel);
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [layout, drops, visible, live, theme, still, w, h]);

  const banksOn = (side: RiverBank["side"]) => layout?.banks.filter((bank) => bank.side === side).map((bank) => <BankLabel key={bank.investor} bank={bank} />);
  return (
    <>
      <span className="ph-river-banks">{banksOn("sell")}</span>
      <span ref={plotRef} className="ph-river-plot">
        <canvas ref={streamCanvas} aria-hidden="true" />
        <canvas ref={dropCanvas} aria-hidden="true" />
        {layout?.blocks.map((block) => <BlockLabel key={block.sector.code} block={block} />)}
      </span>
      <span className="ph-river-banks">{banksOn("buy")}</span>
    </>
  );
}

function RiverLead({ marketName, total }: { readonly marketName: string; readonly total: InvestorAmounts }) {
  const headline = headlineOf(total);
  if (headline === null) return <h2 className="phone-lead">{marketName} 투자자별 돈의 흐름</h2>;
  const last = headline.buyers.length - 1;
  return (
    <h2 className="phone-lead" data-testid="home-river-headline">
      {subject(RIVER_INVESTOR_LABEL[headline.seller])} 판 {headline.soldText}를
      <br />
      {headline.buyers.map((buyer, index) => (
        <Fragment key={buyer}>{(index === last ? subject : partner)(RIVER_INVESTOR_LABEL[buyer])} </Fragment>
      ))}
      {headline.boughtNearlyAll ? "받았습니다" : "가장 많이 받았습니다"}
    </h2>
  );
}

export function PhoneRiver({
  market,
  marketName,
  enabled,
  live,
  onOpenFlow,
}: {
  readonly market: Market;
  readonly marketName: string;
  readonly enabled: boolean;
  readonly live: boolean;
  readonly onOpenFlow: () => void;
}) {
  const sectorsQuery = useMarketSectors(market, { enabled });
  const investors = useMarketIndex(market, { enabled }).data?.investors;
  const card = sectorsQuery.data?.context.market === market ? sectorsQuery.data : undefined;
  const sectors = useMemo(
    () => (card?.sectors.status === "ok" && card.flows.status === "ok" ? riverSectorsOf(card.sectors.value, card.flows.value) : NO_SECTORS),
    [card],
  );
  const total = useMemo<InvestorAmounts>(() => {
    if (investors?.status === "ok" && investors.value !== null) {
      return withOther(Number(investors.value.foreignEok), Number(investors.value.institutionEok), Number(investors.value.individualEok));
    }
    const sumOf = (investor: "foreign" | "institution" | "individual") => sectors.reduce((sum, sector) => sum + sector.net[investor], 0);
    return withOther(sumOf("foreign"), sumOf("institution"), sumOf("individual"));
  }, [investors, sectors]);
  const flowing = sectors.some((sector) => Object.values(sector.net).some((eok) => eok !== 0));

  return (
    <section className="ph-river" aria-label={`${marketName} 돈의 흐름`} data-home-card="river">
      <RiverLead marketName={marketName} total={total} />
      {flowing ? (
        <button type="button" className="ph-river-open" aria-label={`${marketName} 시장 수급 보기`} onClick={onOpenFlow}>
          <UprightRiver key={market} sectors={sectors} live={live} />
        </button>
      ) : enabled && sectorsQuery.isPending ? (
        <Skeleton label="업종별 수급 불러오는 중" shape="chart" />
      ) : (
        <p className="ph-river-note">{sectorsQuery.isError ? "업종별 수급을 불러오지 못했습니다" : "아직 집계된 업종별 수급이 없습니다"}</p>
      )}
    </section>
  );
}
