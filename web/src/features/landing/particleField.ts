import { HOLD_RATIO, STEP_COUNT } from "./scrollProgress";

export const ALPHAS = [0.26, 0.52, 0.9] as const;
export const FORM_GAIN = [0.85, 1, 1, 1, 0.8] as const;
export const FORM_SIZE = [1, 1, 1, 1.9, 1] as const;
export const MIN_PARTICLES = 700;
export const MAX_PARTICLES = 2600;
export const PARTICLE_AREA_PX = 520;
export const MIN_STILL_PARTICLES = 500;
export const MAX_STILL_PARTICLES = 1400;
export const STILL_AREA_PX = 110;
export const DPR_CAP = 2;
export const MAX_FRAME_DT_MS = 50;
export const SPRING_STIFFNESS = 0.07;
export const SPRING_DAMPING = 0.78;
export const POINTER_RADIUS = 120;
export const POINTER_PUSH = 5;
export const MAX_PARTICLE_DELAY = 0.4;
export const NARROW_BREAKPOINT = 900;
export const BUCKET_COUNT = 9;
export const REPLAY_CLOCK_BASE_MS = 37447316;
export const REPLAY_CLOCK_INTERVAL_MS = 66;

const POINTER_RADIUS_SQ = POINTER_RADIUS * POINTER_RADIUS;
const MIDPOINT_ROW = 255;

export interface StageRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface ParticleFieldOptions {
  readonly width: number;
  readonly height: number;
  readonly stage: StageRect;
  readonly count: number;
  readonly compact: boolean;
  readonly spanFullWidth: boolean;
}

export interface ParticleFieldData {
  readonly count: number;
  readonly width: number;
  readonly height: number;
  readonly xs: readonly Float32Array[];
  readonly ys: readonly Float32Array[];
  readonly colors: readonly Uint8Array[];
  readonly alphas: readonly Uint8Array[];
  readonly rowOf: Uint8Array;
  readonly depthDx: Float32Array;
  readonly depthCx: number;
  readonly rows: number;
  readonly delay: Float32Array;
  readonly phase: Float32Array;
  readonly size: Float32Array;
}

export interface TransitionState {
  readonly from: number;
  readonly to: number;
  readonly move: number;
  readonly blend: number;
  readonly sizeScale: number;
  readonly gain: number;
}

export interface PointerState {
  readonly active: boolean;
  readonly x: number;
  readonly y: number;
}

export interface ParticleSimulation {
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly bucket: Uint8Array;
  readonly rowGain: Float32Array;
}

interface SyntheticCandle {
  readonly open: number;
  readonly close: number;
  readonly high: number;
  readonly low: number;
  readonly volume: number;
}

interface TreemapTile {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

type TreemapDot = readonly [number, number, number, number];

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function snap(value: number): number {
  return Math.round(value / 3) * 3;
}

export function smoothstep(value: number): number {
  return value * value * (3 - 2 * value);
}

export function formatReplayClock(elapsedSeconds: number): string {
  const safeElapsed = Number.isFinite(elapsedSeconds) && elapsedSeconds > 0 ? elapsedSeconds : 0;
  const totalMs = Math.floor(REPLAY_CLOCK_BASE_MS + safeElapsed * 1000);
  const hours = Math.floor(totalMs / 3600000) % 24;
  const minutes = Math.floor(totalMs / 60000) % 60;
  const seconds = Math.floor(totalMs / 1000) % 60;
  const millis = totalMs % 1000;
  return `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}.${String(millis).padStart(3, "0")}`;
}

export function createRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function particleCount(width: number, height: number): number {
  return Math.round(Math.min(MAX_PARTICLES, Math.max(MIN_PARTICLES, (width * height) / PARTICLE_AREA_PX)));
}

export function stillParticleCount(width: number, height: number): number {
  return Math.round(Math.min(MAX_STILL_PARTICLES, Math.max(MIN_STILL_PARTICLES, (width * height) / STILL_AREA_PX)));
}

export function stageRect(width: number, height: number): StageRect {
  const gutter = Math.min(72, Math.max(16, width * 0.05));
  if (width < NARROW_BREAKPOINT) {
    return { x: gutter, y: height * 0.57, w: width - gutter * 2, h: height * 0.32 };
  }
  return { x: width * 0.55, y: height * 0.19, w: width * 0.45 - gutter, h: height * 0.58 };
}

function splitTiles(x: number, y: number, w: number, h: number, weights: readonly number[], out: TreemapTile[]): void {
  if (weights.length <= 1) {
    out.push({ x, y, w, h });
    return;
  }
  const total = weights.reduce((sum, value) => sum + value, 0);
  let acc = 0;
  let cut = 0;
  while (cut < weights.length - 1 && acc + weights[cut]! <= total / 2) {
    acc += weights[cut]!;
    cut += 1;
  }
  if (cut === 0) {
    acc = weights[0]!;
    cut = 1;
  }
  const ratio = acc / total;
  if (w >= h) {
    splitTiles(x, y, w * ratio, h, weights.slice(0, cut), out);
    splitTiles(x + w * ratio, y, w * (1 - ratio), h, weights.slice(cut), out);
  } else {
    splitTiles(x, y, w, h * ratio, weights.slice(0, cut), out);
    splitTiles(x, y + h * ratio, w, h * (1 - ratio), weights.slice(cut), out);
  }
}

export function buildParticleField(options: ParticleFieldOptions): ParticleFieldData {
  const { width, height, stage, count, compact, spanFullWidth } = options;
  const xs: Float32Array[] = [];
  const ys: Float32Array[] = [];
  const colors: Uint8Array[] = [];
  const alphas: Uint8Array[] = [];
  for (let form = 0; form < STEP_COUNT; form++) {
    xs.push(new Float32Array(count));
    ys.push(new Float32Array(count));
    colors.push(new Uint8Array(count));
    alphas.push(new Uint8Array(count));
  }

  const x0Form = xs[0]!;
  const y0Form = ys[0]!;
  const c0Form = colors[0]!;
  const a0Form = alphas[0]!;
  {
    const rand = createRng(11);
    for (let i = 0; i < count; i++) {
      x0Form[i] = clamp(rand() * width, 0, width);
      y0Form[i] = clamp(rand() * height, 0, height);
      const colorPick = rand();
      c0Form[i] = colorPick < 0.64 ? 0 : colorPick < 0.82 ? 1 : 2;
      const alphaPick = rand();
      a0Form[i] = alphaPick < 0.5 ? 0 : alphaPick < 0.86 ? 1 : 2;
    }
  }

  const x1Form = xs[1]!;
  const y1Form = ys[1]!;
  const c1Form = colors[1]!;
  const a1Form = alphas[1]!;
  {
    const rand = createRng(23);
    const candleCount = compact ? 14 : 24;
    const chartHeight = stage.h * 0.78;
    const volTop = stage.y + stage.h * 0.84;
    const volHeight = stage.h * 0.16;
    const candleWidth = stage.w / candleCount;
    const bodyWidth = Math.max(6, candleWidth * 0.56);
    const candles: SyntheticCandle[] = [];
    let price = 0.3;
    let lo = Infinity;
    let hi = -Infinity;
    for (let k = 0; k < candleCount; k++) {
      const open = price;
      const close = open + (rand() - 0.4) * 0.17;
      const high = Math.max(open, close) + rand() * 0.06;
      const low = Math.min(open, close) - rand() * 0.06;
      candles.push({ open, close, high, low, volume: 0.25 + Math.abs(close - open) * 4 + rand() * 0.35 });
      price = close;
      lo = Math.min(lo, low);
      hi = Math.max(hi, high);
    }
    const span = hi - lo || 1;
    const priceToY = (value: number) => stage.y + chartHeight * (0.96 - ((value - lo) / span) * 0.92);
    const weights = candles.map((candle) => (
      Math.max(8, Math.abs(priceToY(candle.open) - priceToY(candle.close))) * bodyWidth
      + (priceToY(candle.low) - priceToY(candle.high)) * 3
    ));
    const totalWeight = weights.reduce((sum, weight) => sum + weight, 0);
    const maxVolume = Math.max(...candles.map((candle) => candle.volume));
    const ma = candles.map((_, k) => {
      let sum = 0;
      let samples = 0;
      for (let j = Math.max(0, k - 4); j <= k; j++) {
        sum += candles[j]!.close;
        samples += 1;
      }
      return sum / samples;
    });
    const volCount = Math.floor(count * 0.2);
    const maCount = Math.floor(count * 0.12);
    for (let i = 0; i < count; i++) {
      if (i < maCount) {
        const u = rand() * (candleCount - 1);
        const k = Math.floor(u);
        const frac = u - k;
        const nextMa = ma[Math.min(candleCount - 1, k + 1)]!;
        const curMa = ma[k]!;
        x1Form[i] = clamp(stage.x + (u + 0.5) * candleWidth, 0, width);
        y1Form[i] = clamp(priceToY(curMa + (nextMa - curMa) * frac) - 10, 0, height);
        c1Form[i] = 0;
        a1Form[i] = 2;
        continue;
      }
      let pick = rand() * totalWeight;
      let k = 0;
      while (k < candleCount - 1 && pick > weights[k]!) {
        pick -= weights[k]!;
        k += 1;
      }
      const candle = candles[k]!;
      const up = candle.close >= candle.open;
      const cx = stage.x + (k + 0.5) * candleWidth;
      c1Form[i] = up ? 1 : 2;
      if (i < maCount + volCount) {
        const barHeight = (candle.volume / maxVolume) * volHeight;
        x1Form[i] = clamp(snap(cx + (rand() - 0.5) * bodyWidth), 0, width);
        y1Form[i] = clamp(snap(volTop + volHeight - rand() * barHeight), 0, height);
        a1Form[i] = 1;
        continue;
      }
      const top = priceToY(Math.max(candle.open, candle.close));
      const bottom = Math.max(top + 8, priceToY(Math.min(candle.open, candle.close)));
      const bodyArea = (bottom - top) * bodyWidth;
      if (rand() * weights[k]! < bodyArea) {
        x1Form[i] = clamp(snap(cx + (rand() - 0.5) * bodyWidth), 0, width);
        y1Form[i] = clamp(snap(top + rand() * (bottom - top)), 0, height);
        a1Form[i] = 2;
      } else {
        x1Form[i] = clamp(cx, 0, width);
        y1Form[i] = clamp(priceToY(candle.low) + rand() * (priceToY(candle.high) - priceToY(candle.low)), 0, height);
        a1Form[i] = 1;
      }
    }
  }

  const rows = compact ? 7 : 10;
  const rowOf = new Uint8Array(count);
  const depthDx = new Float32Array(count);
  const depthCx = stage.x + stage.w * 0.5;
  const x2Form = xs[2]!;
  const y2Form = ys[2]!;
  const c2Form = colors[2]!;
  const a2Form = alphas[2]!;
  {
    const rand = createRng(37);
    const rowHeight = stage.h / (rows * 2 + 1);
    const halfWidth = stage.w * 0.5;
    const lengths: number[] = [];
    for (let j = 0; j < rows * 2; j++) {
      const dist = j < rows ? rows - j : j - rows + 1;
      lengths.push(halfWidth * (0.2 + 0.8 * Math.pow(dist / rows, 0.8)) * (0.62 + 0.38 * rand()));
    }
    const totalLength = lengths.reduce((sum, length) => sum + length, 0);
    const midCount = Math.floor(count * 0.04);
    for (let i = 0; i < count; i++) {
      if (i < midCount) {
        rowOf[i] = MIDPOINT_ROW;
        depthDx[i] = (rand() - 0.5) * halfWidth * 0.5;
        y2Form[i] = clamp(stage.y + rows * rowHeight + rowHeight * 0.5, 0, height);
        c2Form[i] = 0;
        a2Form[i] = 2;
        continue;
      }
      let pick = rand() * totalLength;
      let j = 0;
      while (j < rows * 2 - 1 && pick > lengths[j]!) {
        pick -= lengths[j]!;
        j += 1;
      }
      const ask = j < rows;
      const u = rand();
      rowOf[i] = j;
      depthDx[i] = (ask ? -1 : 1) * u * lengths[j]!;
      y2Form[i] = clamp(snap(stage.y + ((ask ? j : j + 1) + 0.22 + rand() * 0.56) * rowHeight), 0, height);
      c2Form[i] = ask ? 2 : 1;
      a2Form[i] = u < 0.45 ? 2 : 1;
    }
    for (let i = 0; i < count; i++) {
      x2Form[i] = clamp(depthCx + depthDx[i]!, 0, width);
    }
  }

  const x3Form = xs[3]!;
  const y3Form = ys[3]!;
  const c3Form = colors[3]!;
  const a3Form = alphas[3]!;
  {
    const rand = createRng(53);
    const tileCount = compact ? 10 : 17;
    const weights = Array.from({ length: tileCount }, (_, k) => 1 / (k + 1.6) + rand() * 0.05).sort((a, b) => b - a);
    const tiles: TreemapTile[] = [];
    splitTiles(stage.x, stage.y, stage.w, stage.h, weights, tiles);
    const step = Math.sqrt((stage.w * stage.h) / Math.max(1, count)) * 1.16;
    const gap = step * 0.75;
    const dots: TreemapDot[] = [];
    for (const tile of tiles) {
      const change = (rand() - 0.44) * 10;
      const color = Math.abs(change) < 0.5 ? 0 : change > 0 ? 1 : 2;
      const alpha = Math.abs(change) > 3 ? 2 : Math.abs(change) > 1.4 ? 1 : 0;
      const nx = Math.max(1, Math.floor((tile.w - gap * 2) / step) + 1);
      const ny = Math.max(1, Math.floor((tile.h - gap * 2) / step) + 1);
      const ox = tile.x + (tile.w - (nx - 1) * step) / 2;
      const oy = tile.y + (tile.h - (ny - 1) * step) / 2;
      for (let a = 0; a < nx; a++) {
        for (let b = 0; b < ny; b++) {
          dots.push([ox + a * step, oy + b * step, color, alpha]);
        }
      }
    }
    for (let i = dots.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const swap = dots[i]!;
      dots[i] = dots[j]!;
      dots[j] = swap;
    }
    for (let i = 0; i < count; i++) {
      const dot = dots[i % dots.length]!;
      x3Form[i] = clamp(dot[0], 0, width);
      y3Form[i] = clamp(dot[1], 0, height);
      c3Form[i] = dot[2];
      a3Form[i] = dot[3];
    }
  }

  const x4Form = xs[4]!;
  const y4Form = ys[4]!;
  const c4Form = colors[4]!;
  const a4Form = alphas[4]!;
  {
    const rand = createRng(71);
    const fullSpan = spanFullWidth && !compact;
    const xStart = fullSpan ? width * 0.04 : stage.x;
    const xEnd = stage.x + stage.w - 8;
    const yBase = fullSpan ? height * 0.84 : stage.y + stage.h * 0.78;
    const rise = fullSpan ? height * 0.12 : stage.h * 0.5;
    const lineY = (u: number) => yBase - Math.pow(u, 1.7) * rise;
    const dotCount = Math.floor(count * 0.06);
    for (let i = 0; i < count; i++) {
      if (i < dotCount) {
        const angle = rand() * Math.PI * 2;
        const radius = Math.sqrt(rand()) * 6;
        x4Form[i] = clamp(xEnd + Math.cos(angle) * radius, 0, width);
        y4Form[i] = clamp(lineY(1) + Math.sin(angle) * radius, 0, height);
        c4Form[i] = 1;
        a4Form[i] = 2;
        continue;
      }
      const u = rand();
      x4Form[i] = clamp(xStart + u * (xEnd - xStart), 0, width);
      y4Form[i] = clamp(lineY(u) + (rand() - 0.5) * 2, 0, height);
      c4Form[i] = 0;
      a4Form[i] = u > 0.7 ? 1 : 0;
    }
  }

  const attrRand = createRng(97);
  const delay = new Float32Array(count);
  const phase = new Float32Array(count);
  const size = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    delay[i] = attrRand() * MAX_PARTICLE_DELAY;
    phase[i] = attrRand() * Math.PI * 2;
    size[i] = 1.6 + Math.floor(attrRand() * 3) * 0.5;
  }

  return { count, width, height, xs, ys, colors, alphas, rowOf, depthDx, depthCx, rows, delay, phase, size };
}

export function transitionOf(progress: number, stepCount: number = STEP_COUNT): TransitionState {
  const scene = clamp01(progress) * stepCount;
  const from = Math.min(stepCount - 1, Math.floor(scene));
  const to = Math.min(stepCount - 1, from + 1);
  const move = from === to ? 0 : clamp01((scene - from - HOLD_RATIO) / (1 - HOLD_RATIO));
  const blend = smoothstep(move);
  const fromSize = FORM_SIZE[from] ?? 1;
  const toSize = FORM_SIZE[to] ?? 1;
  const fromGain = FORM_GAIN[from] ?? 1;
  const toGain = FORM_GAIN[to] ?? 1;
  return {
    from,
    to,
    move,
    blend,
    sizeScale: fromSize + (toSize - fromSize) * blend,
    gain: fromGain + (toGain - fromGain) * blend,
  };
}

export function particleEase(move: number, delay: number): number {
  return smoothstep(clamp01((move - delay) / (1 - MAX_PARTICLE_DELAY)));
}

export function updateRowGain(rowGain: Float32Array, rows: number, time: number): void {
  for (let j = 0; j < rows * 2; j++) {
    rowGain[j] = 0.74 + 0.26 * Math.sin(time * (0.9 + (j % 5) * 0.37) + j * 1.9);
  }
}

export function evaluateTarget(
  field: ParticleFieldData,
  form: number,
  index: number,
  time: number,
  rowGain: Float32Array,
  out: [number, number],
): void {
  const formXs = field.xs[form];
  const formYs = field.ys[form];
  let x = formXs ? (formXs[index] ?? 0) : 0;
  let y = formYs ? (formYs[index] ?? 0) : 0;
  if (form === 0) {
    const phase = field.phase[index] ?? 0;
    x += Math.sin(time * 0.27 + phase) * 16;
    y += Math.cos(time * 0.21 + phase * 1.7) * 16;
  } else if (form === 2) {
    const row = field.rowOf[index] ?? MIDPOINT_ROW;
    const scale = row === MIDPOINT_ROW ? 1 : (rowGain[row] ?? 1);
    x = field.depthCx + (field.depthDx[index] ?? 0) * scale;
  } else if (form === 4) {
    y += Math.sin(x * 0.011 - time * 0.9) * 2.5;
  }
  out[0] = x;
  out[1] = y;
}

export function createSimulation(field: ParticleFieldData, initialForm = 0): ParticleSimulation {
  const form = clamp(initialForm, 0, field.xs.length - 1);
  const startXs = field.xs[form]!;
  const startYs = field.ys[form]!;
  const startColors = field.colors[form]!;
  const startAlphas = field.alphas[form]!;
  const px = new Float32Array(field.count);
  const py = new Float32Array(field.count);
  const vx = new Float32Array(field.count);
  const vy = new Float32Array(field.count);
  const bucket = new Uint8Array(field.count);
  const rowGain = new Float32Array(32);
  for (let i = 0; i < field.count; i++) {
    px[i] = startXs[i]!;
    py[i] = startYs[i]!;
    bucket[i] = startColors[i]! * 3 + startAlphas[i]!;
  }
  return { px, py, vx, vy, bucket, rowGain };
}

export function stepSimulation(
  field: ParticleFieldData,
  sim: ParticleSimulation,
  transition: TransitionState,
  pointer: PointerState,
  time: number,
  dtMs: number,
): void {
  const dt = Math.min(MAX_FRAME_DT_MS, Math.max(0, dtMs));
  const k = dt / 16.7;
  updateRowGain(sim.rowGain, field.rows, time);
  const target: [number, number] = [0, 0];
  const fromColors = field.colors[transition.from]!;
  const fromAlphas = field.alphas[transition.from]!;
  const toColors = field.colors[transition.to]!;
  const toAlphas = field.alphas[transition.to]!;

  for (let i = 0; i < field.count; i++) {
    const ease = particleEase(transition.move, field.delay[i]!);
    evaluateTarget(field, transition.from, i, time, sim.rowGain, target);
    let tx = target[0];
    let ty = target[1];
    if (ease > 0) {
      evaluateTarget(field, transition.to, i, time, sim.rowGain, target);
      tx += (target[0] - tx) * ease;
      ty += (target[1] - ty) * ease;
    }
    const curX = sim.px[i]!;
    const curY = sim.py[i]!;
    let fx = (tx - curX) * SPRING_STIFFNESS;
    let fy = (ty - curY) * SPRING_STIFFNESS;
    if (pointer.active) {
      const dx = curX - pointer.x;
      const dy = curY - pointer.y;
      const d2 = dx * dx + dy * dy;
      if (d2 < POINTER_RADIUS_SQ) {
        const dist = Math.sqrt(d2) || 1;
        const push = (1 - dist / POINTER_RADIUS) * POINTER_PUSH;
        fx += (dx / dist) * push;
        fy += (dy / dist) * push;
      }
    }
    const nextVx = (sim.vx[i]! + fx * k) * SPRING_DAMPING;
    const nextVy = (sim.vy[i]! + fy * k) * SPRING_DAMPING;
    sim.vx[i] = nextVx;
    sim.vy[i] = nextVy;
    sim.px[i] = curX + nextVx * k;
    sim.py[i] = curY + nextVy * k;
    sim.bucket[i] = ease < 0.5
      ? fromColors[i]! * 3 + fromAlphas[i]!
      : toColors[i]! * 3 + toAlphas[i]!;
  }
}
