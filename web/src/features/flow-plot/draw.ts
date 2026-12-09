import { barDomainMax, breakSpans, lineSegments, valueDomain, valueTicks, valueToY, type FlowSegment } from "./domain";
import { flowTimeDomain, flowTimeTicks, formatMinute, minuteToX } from "./timeAxis";
import type { FlowFrame, FlowGeometry, FlowPalette, FlowPlotSpec, FlowRect, FlowValueDomain } from "./types";

export type FlowCanvas = Pick<
  CanvasRenderingContext2D,
  | "save" | "restore" | "beginPath" | "closePath" | "moveTo" | "lineTo" | "rect" | "clip" | "fill" | "stroke" | "fillRect" | "clearRect" | "arc"
  | "setLineDash" | "fillText" | "measureText"
  | "fillStyle" | "strokeStyle" | "lineWidth" | "font" | "textAlign" | "textBaseline"
>;

export interface FlowDrawInput {
  readonly frame: FlowFrame;
  readonly count: number;
  readonly spec: FlowPlotSpec;
  readonly geometry: FlowGeometry;
  readonly palette: FlowPalette;
  readonly cursorIndex: number | null;
}

const MAIN_WIDTH = 1.6;
const AUX_WIDTH = 1;
const DASH = [4, 3];
const HATCH_STEP = 6;
const DOT_RADIUS = 2.5;
const AXIS_LABEL_GAP = 4;
const VALUE_TICK_COUNT = 5;
const TAG_PADDING = 3;

interface Scales {
  readonly timeDomain: { min: number; max: number };
  readonly mainDomain: FlowValueDomain;
  readonly auxDomain: FlowValueDomain;
  readonly barMax: number;
}

function scalesOf(input: FlowDrawInput): Scales {
  const { frame, count, spec } = input;
  const timeDomain = flowTimeDomain(frame, count);
  const mainDomain = valueDomain(spec.auxOnOwnScale ? [frame.main] : [frame.main, frame.aux], count, spec.baseline);
  const auxDomain = spec.auxOnOwnScale ? valueDomain([frame.aux], count, 0) : mainDomain;
  return { timeDomain, mainDomain, auxDomain, barMax: barDomainMax(frame, count) };
}

function pathLine(context: FlowCanvas, values: readonly (number | null)[], segment: FlowSegment, xOf: (index: number) => number, yOf: (value: number) => number): void {
  context.moveTo(xOf(segment.from), yOf(values[segment.from]!));
  for (let index = segment.from + 1; index <= segment.to; index += 1) context.lineTo(xOf(index), yOf(values[index]!));
}

function drawGrid(context: FlowCanvas, input: FlowDrawInput, scales: Scales): void {
  const { geometry, palette, spec } = input;
  const { plot } = geometry;
  context.lineWidth = 1;
  context.strokeStyle = palette.lineSubtle;
  context.beginPath();
  for (const tick of valueTicks(scales.mainDomain, VALUE_TICK_COUNT)) {
    const y = Math.round(valueToY(tick, scales.mainDomain, plot.y, plot.h)) + 0.5;
    context.moveTo(plot.x, y);
    context.lineTo(plot.x + plot.w, y);
  }
  context.stroke();

  const baselineY = Math.round(valueToY(spec.baseline, scales.mainDomain, plot.y, plot.h)) + 0.5;
  context.strokeStyle = palette.lineStrong;
  context.setLineDash(DASH);
  context.beginPath();
  context.moveTo(plot.x, baselineY);
  context.lineTo(plot.x + plot.w, baselineY);
  context.stroke();
  context.setLineDash([]);
}

function drawAxes(context: FlowCanvas, input: FlowDrawInput, scales: Scales): void {
  const { geometry, palette, spec } = input;
  const { plot } = geometry;
  context.font = palette.labelFont;
  context.fillStyle = palette.textMuted;
  context.textBaseline = "top";
  const ticks = flowTimeTicks(scales.timeDomain, plot.x, plot.w, geometry.width);
  for (const tick of ticks) {
    context.textAlign = "center";
    context.fillText(formatMinute(tick.minute), tick.labelX, geometry.timeAxisY + 2);
  }
  if (geometry.compact) return;
  context.textAlign = "left";
  context.textBaseline = "middle";
  for (const tick of valueTicks(scales.mainDomain, VALUE_TICK_COUNT)) {
    const y = valueToY(tick, scales.mainDomain, plot.y, plot.h);
    if (y < plot.y + 4 || y > plot.y + plot.h - 4) continue;
    context.fillText(spec.formatValue(tick), plot.x + plot.w + AXIS_LABEL_GAP, y);
  }
}

function drawAreas(context: FlowCanvas, input: FlowDrawInput, scales: Scales, xOf: (index: number) => number): void {
  const { frame, count, spec, geometry, palette } = input;
  if (!spec.fillAroundBaseline) return;
  const { plot } = geometry;
  const baselineY = valueToY(spec.baseline, scales.mainDomain, plot.y, plot.h);
  const yOf = (value: number) => valueToY(value, scales.mainDomain, plot.y, plot.h);
  const regions: readonly [string, number, number][] = [
    [palette.upSoft, plot.y, baselineY],
    [palette.downSoft, baselineY, plot.y + plot.h],
  ];
  for (const [color, top, bottom] of regions) {
    context.save();
    context.beginPath();
    context.rect(plot.x, top, plot.w, Math.max(0, bottom - top));
    context.clip();
    context.fillStyle = color;
    for (const segment of lineSegments(frame, frame.main, count)) {
      if (segment.to <= segment.from) continue;
      context.beginPath();
      context.moveTo(xOf(segment.from), baselineY);
      for (let index = segment.from; index <= segment.to; index += 1) context.lineTo(xOf(index), yOf(frame.main[index]!));
      context.lineTo(xOf(segment.to), baselineY);
      context.closePath();
      context.fill();
    }
    context.restore();
  }
}

function drawBars(context: FlowCanvas, input: FlowDrawInput, scales: Scales, xOf: (index: number) => number): void {
  const { frame, count, geometry, palette } = input;
  const { bars, plot } = geometry;
  const middle = bars.y + bars.h / 2;
  const half = bars.h / 2 - 1;
  const perMinute = plot.w / Math.max(1, scales.timeDomain.max - scales.timeDomain.min);
  const barWidth = Math.max(1, perMinute - (perMinute > 3 ? 1 : 0));
  context.strokeStyle = palette.lineSubtle;
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(bars.x, Math.round(middle) + 0.5);
  context.lineTo(bars.x + bars.w, Math.round(middle) + 0.5);
  context.stroke();
  if (scales.barMax <= 0) return;
  for (const [color, values, direction] of [
    [palette.up, frame.up, -1],
    [palette.down, frame.down, 1],
  ] as const) {
    context.fillStyle = color;
    for (let index = 0; index < count; index += 1) {
      const size = (values[index] ?? 0) / scales.barMax;
      if (size <= 0) continue;
      const extent = Math.max(1, size * half);
      const x = xOf(index) - barWidth / 2;
      context.fillRect(x, direction < 0 ? middle - extent : middle, barWidth, extent);
    }
  }
}

function drawHatch(context: FlowCanvas, input: FlowDrawInput, xOf: (index: number) => number): void {
  const { frame, count, geometry, palette } = input;
  const spans = breakSpans(frame, count);
  if (spans.length === 0) return;
  const { plot } = geometry;
  context.save();
  context.strokeStyle = palette.lineStrong;
  context.lineWidth = 1;
  for (const span of spans) {
    const left = xOf(span.from);
    const right = xOf(span.to);
    context.save();
    context.beginPath();
    context.rect(left, plot.y, Math.max(1, right - left), plot.h);
    context.clip();
    context.beginPath();
    for (let x = left - plot.h; x < right + plot.h; x += HATCH_STEP) {
      context.moveTo(x, plot.y + plot.h);
      context.lineTo(x + plot.h, plot.y);
    }
    context.stroke();
    context.restore();
  }
  context.restore();
}

function strokeSeries(context: FlowCanvas, frame: FlowFrame, values: readonly (number | null)[], count: number, xOf: (index: number) => number, yOf: (value: number) => number, color: string, width: number, dashed: boolean): void {
  context.strokeStyle = color;
  context.lineWidth = width;
  context.setLineDash(dashed ? DASH : []);
  context.beginPath();
  let single: FlowSegment | null = null;
  for (const segment of lineSegments(frame, values, count)) {
    if (segment.to === segment.from) single = segment;
    else pathLine(context, values, segment, xOf, yOf);
  }
  context.stroke();
  context.setLineDash([]);
  if (single !== null) {
    context.fillStyle = color;
    context.beginPath();
    context.arc(xOf(single.from), yOf(values[single.from]!), DOT_RADIUS, 0, Math.PI * 2);
    context.fill();
  }
}

function drawEndTags(context: FlowCanvas, input: FlowDrawInput, scales: Scales, xOf: (index: number) => number): void {
  const { frame, count, geometry, palette, spec } = input;
  const last = lastPresent(frame.main, count);
  if (last < 0) return;
  const { plot } = geometry;
  const y = valueToY(frame.main[last]!, scales.mainDomain, plot.y, plot.h);
  const label = spec.formatValue(frame.main[last]!);
  context.font = palette.tagFont;
  const width = context.measureText(label).width + TAG_PADDING * 2;
  const x = geometry.compact ? Math.min(plot.w - width, xOf(last) - width - 2) : plot.x + plot.w + 1;
  const tagY = Math.min(plot.y + plot.h - 8, Math.max(plot.y + 8, y));
  context.fillStyle = palette.raised;
  context.fillRect(x, tagY - 8, width, 16);
  context.fillStyle = palette.text;
  context.textAlign = "left";
  context.textBaseline = "middle";
  context.fillText(label, x + TAG_PADDING, tagY);
}

function lastPresent(values: readonly (number | null)[], count: number): number {
  for (let index = count - 1; index >= 0; index -= 1) if (values[index] !== null && values[index] !== undefined) return index;
  return -1;
}

function drawCursor(context: FlowCanvas, input: FlowDrawInput, scales: Scales, xOf: (index: number) => number): void {
  const { cursorIndex, frame, geometry, palette } = input;
  if (cursorIndex === null || cursorIndex < 0 || cursorIndex >= input.count) return;
  const { plot, bars } = geometry;
  const x = Math.round(xOf(cursorIndex)) + 0.5;
  context.strokeStyle = palette.lineStrong;
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(x, plot.y);
  context.lineTo(x, bars.y + bars.h);
  context.stroke();
  const main = frame.main[cursorIndex];
  if (main !== null && main !== undefined) {
    context.fillStyle = palette.text;
    context.beginPath();
    context.arc(x, valueToY(main, scales.mainDomain, plot.y, plot.h), DOT_RADIUS, 0, Math.PI * 2);
    context.fill();
  }
  const aux = frame.aux[cursorIndex];
  if (aux !== null && aux !== undefined) {
    context.fillStyle = palette.textMuted;
    context.beginPath();
    context.arc(x, valueToY(aux, scales.auxDomain, plot.y, plot.h), DOT_RADIUS, 0, Math.PI * 2);
    context.fill();
  }
}

export function drawFlowPlot(context: FlowCanvas, input: FlowDrawInput): void {
  const { geometry, frame, count, spec, palette } = input;
  context.clearRect(0, 0, geometry.width, geometry.height);
  const scales = scalesOf(input);
  const plot: FlowRect = geometry.plot;
  const xOf = (index: number) => minuteToX(frame.minutes[index]!, scales.timeDomain, plot.x, plot.w);
  const mainY = (value: number) => valueToY(value, scales.mainDomain, plot.y, plot.h);
  const auxY = (value: number) => valueToY(value, scales.auxDomain, plot.y, plot.h);

  drawGrid(context, input, scales);
  drawAxes(context, input, scales);
  drawAreas(context, input, scales, xOf);
  drawBars(context, input, scales, xOf);
  drawHatch(context, input, xOf);
  strokeSeries(context, frame, frame.aux, count, xOf, auxY, palette.textMuted, AUX_WIDTH, spec.auxStyle === "dashed");
  strokeSeries(context, frame, frame.main, count, xOf, mainY, palette.text, MAIN_WIDTH, false);
  drawEndTags(context, input, scales, xOf);
  drawCursor(context, input, scales, xOf);
}
