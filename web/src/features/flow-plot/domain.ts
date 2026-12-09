import type { FlowFrame, FlowValueDomain } from "./types";

const DOMAIN_PADDING = 0.08;
const TICK_STEPS = [1, 2, 2.5, 5, 10] as const;

export function valueDomain(series: readonly (readonly (number | null)[])[], count: number, anchor: number): FlowValueDomain {
  let min = anchor;
  let max = anchor;
  for (const values of series) {
    for (let index = 0; index < count; index += 1) {
      const value = values[index];
      if (value === null || value === undefined || !Number.isFinite(value)) continue;
      if (value < min) min = value;
      if (value > max) max = value;
    }
  }
  if (max - min < Number.EPSILON) {
    const half = Math.max(1, Math.abs(anchor) * 0.05);
    return { min: anchor - half, max: anchor + half };
  }
  const pad = (max - min) * DOMAIN_PADDING;
  return { min: min - pad, max: max + pad };
}

export function barDomainMax(frame: FlowFrame, count: number): number {
  let largest = 0;
  for (let index = 0; index < count; index += 1) {
    const up = frame.up[index] ?? 0;
    const down = frame.down[index] ?? 0;
    if (up > largest) largest = up;
    if (down > largest) largest = down;
  }
  return largest;
}

export function valueTicks(domain: FlowValueDomain, maxCount: number): number[] {
  const range = domain.max - domain.min;
  if (!(range > 0) || maxCount < 2) return [];
  const rough = range / (maxCount - 1);
  const magnitude = 10 ** Math.floor(Math.log10(rough));
  const step = (TICK_STEPS.find((candidate) => candidate * magnitude >= rough) ?? 10) * magnitude;
  const ticks: number[] = [];
  for (let tick = Math.ceil(domain.min / step) * step; tick <= domain.max + step * 1e-9; tick += step) {
    ticks.push(Math.round(tick / step) * step);
  }
  return ticks;
}

export function valueToY(value: number, domain: FlowValueDomain, top: number, height: number): number {
  return top + (1 - (value - domain.min) / (domain.max - domain.min)) * height;
}

export interface FlowSegment {
  readonly from: number;
  readonly to: number;
}

export function lineSegments(frame: FlowFrame, values: readonly (number | null)[], count: number): FlowSegment[] {
  const segments: FlowSegment[] = [];
  let from = -1;
  for (let index = 0; index < count; index += 1) {
    const present = values[index] !== null && values[index] !== undefined;
    if (!present || (frame.breaks[index] && from >= 0)) {
      if (from >= 0) segments.push({ from, to: index - 1 });
      from = present ? index : -1;
    } else if (from < 0) {
      from = index;
    }
  }
  if (from >= 0) segments.push({ from, to: count - 1 });
  return segments;
}

export function breakSpans(frame: FlowFrame, count: number): FlowSegment[] {
  const spans: FlowSegment[] = [];
  for (let index = 1; index < count; index += 1) {
    if (frame.breaks[index]) spans.push({ from: index - 1, to: index });
  }
  return spans;
}
