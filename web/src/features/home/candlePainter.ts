import type { Bar } from "../../api/generated/Bar";
import { formatPrice } from "../../lib/format";
import { kstMinuteOfDay } from "../index-intraday/percent";
import { movingAverage } from "./candles";

const PRICE_AXIS_PX = 68;
const TIME_AXIS_PX = 24;
const VOLUME_SHARE = 0.18;
const PANE_GAP_PX = 10;
const TOP_PX = 14;
const BOTTOM_ROOM_PX = 20;
const BODY_SHARE = 0.68;
const VOLUME_ALPHA = 0.34;
const AVERAGE_LENGTH = 20;
const TARGET_PRICE_TICKS = 7;
const HOUR_LABELS: readonly number[] = [10, 11, 12, 13, 14, 15];

export function priceStep(range: number, ticks = TARGET_PRICE_TICKS): number {
  if (range <= 0) return 1;
  const rough = range / ticks;
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  return ([1, 2, 5, 10].find((factor) => factor * magnitude >= rough) ?? 10) * magnitude;
}

export function paintCandles(canvas: HTMLCanvasElement, bars: readonly Bar[], width: number, height: number): void {
  const context = canvas.getContext("2d");
  if (context === null || bars.length === 0) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);

  const style = getComputedStyle(canvas);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const up = token("--up");
  const down = token("--down");
  const axis = token("--text-3");
  const grid = token("--home-grid");

  const high = Math.max(...bars.map((bar) => bar.h));
  const low = Math.min(...bars.map((bar) => bar.l));
  const range = high - low || 1;
  const largestVolume = Math.max(1, ...bars.slice(1).map((bar) => bar.v));
  const plotWidth = width - PRICE_AXIS_PX;
  const step = plotWidth / bars.length;
  const volumeHeight = height * VOLUME_SHARE;
  const priceHeight = height - volumeHeight - TIME_AXIS_PX - PANE_GAP_PX;
  const yOf = (price: number) => TOP_PX + ((high - price) / range) * (priceHeight - BOTTOM_ROOM_PX);

  context.font = `400 12px ${style.fontFamily}`;
  context.textBaseline = "middle";
  const tick = priceStep(range);
  for (let price = Math.ceil(low / tick) * tick; price < high; price += tick) {
    context.fillStyle = grid;
    context.fillRect(0, Math.round(yOf(price)), plotWidth, 1);
    context.fillStyle = axis;
    context.fillText(formatPrice(price, false), plotWidth + 10, yOf(price));
  }

  bars.forEach((bar, index) => {
    const center = index * step + step / 2;
    const left = center - (step * BODY_SHARE) / 2;
    const bodyTop = yOf(Math.max(bar.o, bar.c));
    context.fillStyle = bar.c >= bar.o ? up : down;
    context.fillRect(Math.round(center), yOf(bar.h), 1, Math.max(1, yOf(bar.l) - yOf(bar.h)));
    context.fillRect(left, bodyTop, step * BODY_SHARE, Math.max(1, yOf(Math.min(bar.o, bar.c)) - bodyTop));
    const volume = Math.min(1, bar.v / largestVolume) * volumeHeight;
    context.globalAlpha = VOLUME_ALPHA;
    context.fillRect(left, height - TIME_AXIS_PX - volume, step * BODY_SHARE, volume);
    context.globalAlpha = 1;
  });

  context.strokeStyle = token("--text");
  context.lineWidth = 1.5;
  context.globalAlpha = 0.8;
  context.beginPath();
  let drawing = false;
  movingAverage(bars, AVERAGE_LENGTH).forEach((average, index) => {
    if (average === null) return;
    context[drawing ? "lineTo" : "moveTo"](index * step + step / 2, yOf(average));
    drawing = true;
  });
  context.stroke();
  context.globalAlpha = 1;

  context.fillStyle = axis;
  context.textAlign = "center";
  for (const hour of HOUR_LABELS) {
    const index = bars.findIndex((bar) => Math.floor(kstMinuteOfDay(bar.t) / 60) === hour);
    if (index > 0) context.fillText(`${hour}:00`, index * step, height - TIME_AXIS_PX / 2);
  }
  context.textAlign = "left";
}
