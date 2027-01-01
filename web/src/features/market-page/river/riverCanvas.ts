import { mixPercent, rateSide } from "../../../lib/heat/colors";
import { SECTOR_RATE_RANGE } from "../sectorMap";
import { dropInFocus, dropPosition, streamInFocus, type RiverDrop, type RiverFocus, type RiverInvestor, type RiverLayout } from "./riverModel";

export interface RiverInks {
  readonly investor: Record<RiverInvestor, string>;
  readonly up: string;
  readonly down: string;
  readonly flat: string;
  readonly surface: string;
  readonly page: string;
  readonly drop: string;
  readonly thinDrop: string;
}

const DPR_CAP = 2;
const DIMMED_STREAM = 0.3;
const DIMMED_BLOCK = 0.6;
const LIT_DROP = 0.6;
const DIMMED_DROP = 0.24;
const STREAM_ALPHA = 0.6;
const LABELLED_BLOCK_HEIGHT = 20;
const TALL_BLOCK_HEIGHT = 90;
const THIN_STREAM = 4;
const TAIL_PROGRESS = 0.0045;

export function readRiverInks(element: Element): RiverInks {
  const style = getComputedStyle(element);
  const token = (name: string) => style.getPropertyValue(name).trim();
  return {
    investor: { foreign: token("--inv-foreign"), institution: token("--inv-institution"), individual: token("--inv-individual"), other: token("--text-3") },
    up: token("--tile-up"),
    down: token("--tile-down"),
    flat: token("--raised"),
    surface: token("--surface"),
    page: token("--page-bg"),
    drop: token("--river-drop"),
    thinDrop: token("--text-2"),
  };
}

export function blockInk(rate: number, inks: RiverInks): string {
  const side = rateSide(rate);
  if (side === "flat") return inks.flat;
  return `color-mix(in srgb, ${inks[side]} ${mixPercent(rate, SECTOR_RATE_RANGE)}%, ${inks.surface})`;
}

export function prepareCanvas(canvas: HTMLCanvasElement, width: number, height: number, sharpness: number): CanvasRenderingContext2D | null {
  const ratio = Math.min(DPR_CAP, (window.devicePixelRatio || 1) * sharpness);
  const pixelWidth = Math.round(width * ratio);
  const pixelHeight = Math.round(height * ratio);
  if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
  if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
  const context = canvas.getContext("2d");
  if (context === null) return null;
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  return context;
}

export function drawStreams(context: CanvasRenderingContext2D, layout: RiverLayout, focus: RiverFocus | null, inks: RiverInks): void {
  const { columns } = layout;
  for (const stream of layout.streams) {
    const from = stream.side === "sell" ? columns.sellBank : columns.buyBank;
    const to = stream.side === "sell" ? columns.blockLeft : columns.blockRight;
    const middle = (from + to) / 2;
    const thickness = Math.max(stream.thickness, 0.8);
    const investorInk = inks.investor[stream.investor];
    const sectorInk = blockInk(stream.block.sector.changeRate, inks);
    const gradient = context.createLinearGradient(from, 0, to, 0);
    gradient.addColorStop(0, investorInk);
    gradient.addColorStop(0.34, investorInk);
    gradient.addColorStop(0.7, `color-mix(in srgb, ${investorInk} 45%, ${sectorInk})`);
    gradient.addColorStop(1, sectorInk);
    context.globalAlpha = streamInFocus(stream, focus) ? STREAM_ALPHA : DIMMED_STREAM;
    context.fillStyle = gradient;
    context.beginPath();
    context.moveTo(from, stream.bankTop);
    context.bezierCurveTo(middle, stream.bankTop, middle, stream.blockTop, to, stream.blockTop);
    context.lineTo(to, stream.blockTop + thickness);
    context.bezierCurveTo(middle, stream.blockTop + thickness, middle, stream.bankTop + thickness, from, stream.bankTop + thickness);
    context.closePath();
    context.fill();
    if (stream.thickness > 6) {
      context.strokeStyle = inks.page;
      context.lineWidth = 1;
      context.stroke();
    }
  }
  for (const block of layout.blocks) {
    const lit = layout.streams.some((stream) => stream.block === block && streamInFocus(stream, focus));
    context.globalAlpha = lit ? 1 : DIMMED_BLOCK;
    context.fillStyle = blockInk(block.sector.changeRate, inks);
    context.fillRect(columns.blockLeft - 0.5, block.top, columns.blockRight - columns.blockLeft + 1, Math.max(block.height, 1));
  }
  for (const bank of layout.banks) {
    const lit = layout.streams.some((stream) => stream.investor === bank.investor && stream.side === bank.side && streamInFocus(stream, focus));
    context.globalAlpha = lit ? 1 : DIMMED_BLOCK;
    context.fillStyle = inks.investor[bank.investor];
    context.beginPath();
    context.roundRect(bank.side === "sell" ? columns.sellBank - columns.bankWidth : columns.buyBank, bank.top, columns.bankWidth, Math.max(bank.height, 2), 3);
    context.fill();
  }
  context.globalAlpha = 1;
}

const LABEL_PAD = 8;
const LETTER_REACH = 6;
const RATE_REACH = 27;
const TALL_LETTER_REACH = 11;
const TALL_LABEL_REACH = 50;

const labelReach = (sector: RiverLayout["blocks"][number]["sector"], tall: boolean): number =>
  tall ? sector.name.length * TALL_LETTER_REACH + LABEL_PAD : sector.name.length * LETTER_REACH + RATE_REACH + LABEL_PAD;

function hiddenByLabel(layout: RiverLayout, drop: RiverDrop, x: number, y: number): boolean {
  const { blockLeft, blockRight } = layout.columns;
  if (x <= blockLeft || x >= blockRight) return false;
  const { height, center, sector } = drop.from.block;
  const offset = Math.abs(x - layout.width / 2);
  if (height <= TALL_BLOCK_HEIGHT) return height < LABELLED_BLOCK_HEIGHT || offset < labelReach(sector, false);
  return offset < labelReach(sector, true) && Math.abs(y - center) < TALL_LABEL_REACH;
}

export type DropCover = (layout: RiverLayout, drop: RiverDrop, x: number, y: number) => boolean;

export function drawDrops(context: CanvasRenderingContext2D, layout: RiverLayout, drops: readonly RiverDrop[], focus: RiverFocus | null, inks: RiverInks, covered: DropCover = hiddenByLabel): void {
  const { blockLeft, blockRight } = layout.columns;
  context.clearRect(0, 0, layout.width, layout.height);
  const lit = { wide: new Path2D(), thin: new Path2D() };
  const dimmed = { wide: new Path2D(), thin: new Path2D() };
  for (const drop of drops) {
    const [x, y] = dropPosition(layout, drop, drop.progress);
    if (covered(layout, drop, x, y)) continue;
    const [tailX, tailY] = dropPosition(layout, drop, Math.max(0, drop.progress - TAIL_PROGRESS));
    const thickness = x < blockLeft ? drop.from.thickness : x > blockRight ? drop.to.thickness : drop.from.block.height;
    const paths = dropInFocus(drop, focus) ? lit : dimmed;
    const path = thickness < THIN_STREAM ? paths.thin : paths.wide;
    path.moveTo(tailX, tailY);
    path.lineTo(x + 0.1, y);
  }
  context.lineCap = "round";
  for (const paths of [dimmed, lit]) {
    context.globalAlpha = paths === lit ? LIT_DROP : DIMMED_DROP;
    context.lineWidth = 1.9;
    context.strokeStyle = inks.drop;
    context.stroke(paths.wide);
    context.lineWidth = 1.4;
    context.strokeStyle = inks.thinDrop;
    context.stroke(paths.thin);
  }
  context.globalAlpha = 1;
}

export function advanceDrops(drops: readonly RiverDrop[], seconds: number): void {
  for (const drop of drops) drop.progress = (drop.progress + drop.speed * seconds) % 1;
}
