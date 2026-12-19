import {
  buildBacktestForm,
  buildCandleForm,
  buildNoiseForm,
  buildOrderBookForm,
  buildReviewForm,
  buildSimilarPatternForm,
  buildTreemapForm,
  buildWordmarkForm,
} from "./particleForms";
import {
  clamp,
  clamp01,
  createRng,
  type DiagramAnnotation,
  type FormSlotWriter,
  type HeroAnchor,
  NON_DEPTH_ROW,
  type ParticleFieldOptions,
  type StageRect,
  type TimelineSpan,
} from "./particleTypes";
import { HOLD_RATIO, replayClockAtProgress, replayHoldProgress, STEP_COUNT } from "./scrollProgress";
import { SLIDES } from "./slides";

export { createRng };
export type { DiagramAnnotation, HeroAnchor, ParticleFieldOptions, StageRect, TimelineSpan };

export const ALPHAS = [0.26, 0.52, 0.9] as const;
export const FORM_SIZE = [1, 1, 1, 1.9, 1, 1, 1, 1.1] as const;
export const FORM_GAIN = [0.85, 1, 1, 1, 1, 1, 1, 1] as const;
export const MIN_PARTICLES = 1500;
export const MAX_PARTICLES = 5200;
export const PARTICLE_AREA_PX = 300;
export const MIN_STILL_PARTICLES = 500;
export const MAX_STILL_PARTICLES = 1400;
export const STILL_AREA_PX = 110;
export const DPR_CAP = 2;
export const MAX_FRAME_DT_MS = 50;
export const SPRING_STIFFNESS = 0.07;
export const SPRING_DAMPING = 0.78;
export const POINTER_RADIUS = 120;
export const POINTER_PUSH = 5;
export const TRANSITION_SWEEP = 0.9;
export const HERO_SPRING_STIFFNESS = 0.09;
export const HERO_SPRING_DAMPING = 0.74;
export const HERO_TRAIL_MAX = 44;
export const NARROW_BREAKPOINT = 900;
export const BUCKET_COUNT = 9;

const POINTER_RADIUS_SQ = POINTER_RADIUS * POINTER_RADIUS;
const INTRO_DURATION_MS = 1500;

export interface ParticleFieldData {
  readonly count: number;
  readonly width: number;
  readonly height: number;
  readonly xs: readonly Float32Array[];
  readonly ys: readonly Float32Array[];
  readonly colors: readonly Uint8Array[];
  readonly alphas: readonly Uint8Array[];
  readonly orders: readonly Float32Array[];
  readonly heroes: readonly HeroAnchor[];
  readonly annotations: readonly (readonly DiagramAnnotation[])[];
  readonly live: Uint8Array;
  readonly liveOpenY: number;
  readonly rows: number;
  readonly rowOf: Uint8Array;
  readonly depthDx: Float32Array;
  readonly depthCx: number;
  readonly timeline: TimelineSpan;
  readonly phase: Float32Array;
  readonly size: Float32Array;
  readonly sign: Float32Array;
}

export interface StaticFormData {
  readonly count: number;
  readonly xs: Float32Array;
  readonly ys: Float32Array;
  readonly colors: Uint8Array;
  readonly alphas: Uint8Array;
  readonly size: Float32Array;
  readonly hero: HeroAnchor;
  readonly sizeScale: number;
  readonly rows: number;
  readonly rowOf: Uint8Array | null;
  readonly depthDx: Float32Array | null;
  readonly depthCx: number;
  readonly timeline: TimelineSpan | null;
}

export interface TransitionState {
  readonly scene: number;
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

export interface HeroDrawState {
  readonly x: number;
  readonly y: number;
  readonly vx: number;
  readonly vy: number;
  readonly size: number;
  readonly round: number;
  readonly trail: readonly number[];
  readonly settled: number;
  readonly arriveMs: number;
}

export interface ParticleSimulation {
  readonly px: Float32Array;
  readonly py: Float32Array;
  readonly vx: Float32Array;
  readonly vy: Float32Array;
  readonly bucket: Uint8Array;
  readonly rowGain: Float32Array;
  introActive: boolean;
  introProgress: number;
  heroX: number;
  heroY: number;
  heroVx: number;
  heroVy: number;
  readonly heroTrail: number[];
  heroArriveMs: number;
  heroLastSettled: number;
  heroSize: number;
  heroRound: number;
  heroActiveScene: number;
  heroTagOpacity: number;
}

export function smoothstep(value: number): number {
  return value * value * (3 - 2 * value);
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

function createSlotWriter(
  options: ParticleFieldOptions,
  xs: Float32Array,
  ys: Float32Array,
  colors: Uint8Array,
  alphas: Uint8Array,
  orders: Float32Array,
  onHero: (anchor: HeroAnchor) => void,
  annotations: DiagramAnnotation[],
): FormSlotWriter {
  const { width, height, stage, count, compact } = options;
  return {
    width,
    height,
    stage,
    count,
    compact,
    put: (index, x, y, color, alpha, order) => {
      xs[index] = clamp(x, 0, width);
      ys[index] = clamp(y, 0, height);
      colors[index] = color;
      alphas[index] = alpha;
      orders[index] = clamp01(order);
    },
    setHero: onHero,
    addAnnotation: (annotation) => {
      annotations.push(annotation);
    },
  };
}

function buildParticleAttributes(count: number): {
  readonly phase: Float32Array;
  readonly size: Float32Array;
  readonly sign: Float32Array;
} {
  const attrRand = createRng(101);
  const phase = new Float32Array(count);
  const size = new Float32Array(count);
  const sign = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    phase[i] = attrRand() * 6.283;
    size[i] = 1.6 + Math.floor(attrRand() * 3) * 0.5;
    sign[i] = (attrRand() < 0.5 ? -1 : 1) * (0.5 + attrRand() * 0.5);
  }
  return { phase, size, sign };
}

export function buildSingleForm(formIndex: number, options: ParticleFieldOptions): StaticFormData {
  const form = clamp(formIndex, 0, STEP_COUNT - 1);
  const { width, height, stage, count } = options;
  const xs = new Float32Array(count);
  const ys = new Float32Array(count);
  const colors = new Uint8Array(count);
  const alphas = new Uint8Array(count);
  const orders = new Float32Array(count);
  let hero: HeroAnchor = {
    x: clamp(stage.x + stage.w / 2, 0, width),
    y: clamp(stage.y + stage.h / 2, 0, height),
    size: 7,
    round: 0,
  };
  const annotations: DiagramAnnotation[] = [];
  const writer = createSlotWriter(options, xs, ys, colors, alphas, orders, (anchor) => {
    hero = anchor;
  }, annotations);

  let rows = 0;
  let rowOf: Uint8Array | null = null;
  let depthDx: Float32Array | null = null;
  let depthCx = 0;
  let timeline: TimelineSpan | null = null;

  switch (form) {
    case 0:
      buildNoiseForm(writer);
      break;
    case 1:
      buildCandleForm(writer);
      break;
    case 2: {
      const extras = buildOrderBookForm(writer);
      rows = extras.rows;
      rowOf = extras.rowOf;
      depthDx = extras.depthDx;
      depthCx = extras.depthCx;
      timeline = extras.timeline;
      break;
    }
    case 3:
      buildTreemapForm(writer);
      break;
    case 4:
      buildSimilarPatternForm(writer);
      break;
    case 5:
      buildBacktestForm(writer);
      break;
    case 6:
      buildReviewForm(writer);
      break;
    default:
      buildWordmarkForm(writer);
      break;
  }

  const { size } = buildParticleAttributes(count);
  return {
    count,
    xs,
    ys,
    colors,
    alphas,
    size,
    hero,
    sizeScale: FORM_SIZE[form] ?? 1,
    rows,
    rowOf,
    depthDx,
    depthCx,
    timeline,
  };
}

export function buildParticleField(options: ParticleFieldOptions): ParticleFieldData {
  const { width, height, stage, count } = options;
  const xs: Float32Array[] = [];
  const ys: Float32Array[] = [];
  const colors: Uint8Array[] = [];
  const alphas: Uint8Array[] = [];
  const orders: Float32Array[] = [];
  const heroes: HeroAnchor[] = [];
  const annotations: DiagramAnnotation[][] = [];

  for (let form = 0; form < STEP_COUNT; form++) {
    xs.push(new Float32Array(count));
    ys.push(new Float32Array(count));
    colors.push(new Uint8Array(count));
    alphas.push(new Uint8Array(count));
    orders.push(new Float32Array(count));
    heroes.push({
      x: clamp(stage.x + stage.w / 2, 0, width),
      y: clamp(stage.y + stage.h / 2, 0, height),
      size: 7,
      round: 0,
    });
    annotations.push([]);
  }

  const writerFor = (form: number) =>
    createSlotWriter(
      options,
      xs[form]!,
      ys[form]!,
      colors[form]!,
      alphas[form]!,
      orders[form]!,
      (anchor) => {
        heroes[form] = anchor;
      },
      annotations[form]!,
    );

  buildNoiseForm(writerFor(0));
  const { live, liveOpenY } = buildCandleForm(writerFor(1));
  const { rows, rowOf, depthDx, depthCx, timeline } = buildOrderBookForm(writerFor(2));
  buildTreemapForm(writerFor(3));
  buildSimilarPatternForm(writerFor(4));
  buildBacktestForm(writerFor(5));
  buildReviewForm(writerFor(6));
  buildWordmarkForm(writerFor(7));

  const { phase, size, sign } = buildParticleAttributes(count);

  return {
    count,
    width,
    height,
    xs,
    ys,
    colors,
    alphas,
    orders,
    heroes,
    annotations,
    live,
    liveOpenY,
    rows,
    rowOf,
    depthDx,
    depthCx,
    timeline,
    phase,
    size,
    sign,
  };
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
    scene,
    from,
    to,
    move,
    blend,
    sizeScale: fromSize + (toSize - fromSize) * blend,
    gain: fromGain + (toGain - fromGain) * blend,
  };
}

export function particleEase(move: number, order: number): number {
  return smoothstep(clamp01(move * (1 + TRANSITION_SWEEP) - order * TRANSITION_SWEEP));
}

export function liveCandleGain(elapsed: number): number {
  return 0.55 + 0.45 * (0.5 + 0.5 * Math.sin(elapsed * 1.3));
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
  liveGain: number,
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
  } else if (form === 1) {
    if (field.live[index] === 1) {
      y = field.liveOpenY + (y - field.liveOpenY) * liveGain;
    }
  } else if (form === 2) {
    const row = field.rowOf[index] ?? NON_DEPTH_ROW;
    if (row < field.rows * 2) {
      x = field.depthCx + (field.depthDx[index] ?? 0) * (rowGain[row] ?? 1);
    }
  }
  out[0] = x;
  out[1] = y;
}

export function evaluateHeroTarget(
  field: ParticleFieldData,
  form: number,
  elapsed: number,
  liveGain: number,
  replayHold: number,
  out: [number, number],
): void {
  const anchor = field.heroes[form];
  if (!anchor) {
    out[0] = 0;
    out[1] = 0;
    return;
  }
  let x = anchor.x;
  let y = anchor.y;
  if (form === 0) {
    x += Math.sin(elapsed * 0.27) * 16;
    y += Math.cos(elapsed * 0.21) * 16;
  } else if (form === 1) {
    y = field.liveOpenY + (anchor.y - field.liveOpenY) * liveGain;
  } else if (form === 2) {
    x = field.timeline.x0 + (field.timeline.x1 - field.timeline.x0) * (0.08 + 0.84 * clamp01(replayHold));
  }
  out[0] = x;
  out[1] = y;
}

export function resolveHeroTagText(
  sceneIndex: number,
  field: Pick<ParticleFieldData, "heroes">,
  progress: number,
): string {
  const slide = SLIDES[sceneIndex];
  if (!slide) return "";
  const spec = slide.heroTag;
  switch (spec.kind) {
    case "fixed":
      return spec.text;
    case "replay-clock":
      return replayClockAtProgress(progress);
    case "hero-metric":
      return field.heroes[sceneIndex]?.metricTag ?? "";
    case "none":
      return "";
    default: {
      const exhaustive: never = spec;
      return exhaustive;
    }
  }
}

function settledSceneOf(transition: TransitionState): number {
  return transition.move === 0 ? transition.from : transition.move > 0.98 ? transition.to : -1;
}

export function createSimulation(field: ParticleFieldData, initialForm = 0, burst = false): ParticleSimulation {
  const form = clamp(initialForm, 0, field.xs.length - 1);
  const startColors = field.colors[form]!;
  const startAlphas = field.alphas[form]!;
  const px = new Float32Array(field.count);
  const py = new Float32Array(field.count);
  const vx = new Float32Array(field.count);
  const vy = new Float32Array(field.count);
  const bucket = new Uint8Array(field.count);
  const rowGain = new Float32Array(32);
  const liveGain = liveCandleGain(0);
  updateRowGain(rowGain, field.rows, 0);
  const target: [number, number] = [0, 0];
  const origin = field.heroes[0]!;
  for (let i = 0; i < field.count; i++) {
    evaluateTarget(field, form, i, 0, liveGain, rowGain, target);
    px[i] = burst ? origin.x : target[0];
    py[i] = burst ? origin.y : target[1];
    bucket[i] = startColors[i]! * 3 + startAlphas[i]!;
  }
  evaluateHeroTarget(field, form, 0, liveGain, 0, target);
  const heroAnchor = field.heroes[form]!;
  return {
    px,
    py,
    vx,
    vy,
    bucket,
    rowGain,
    introActive: burst,
    introProgress: 0,
    heroX: target[0],
    heroY: target[1],
    heroVx: 0,
    heroVy: 0,
    heroTrail: [],
    heroArriveMs: 0,
    heroLastSettled: -1,
    heroSize: heroAnchor.size,
    heroRound: heroAnchor.round,
    heroActiveScene: form,
    heroTagOpacity: 1,
  };
}

export function heroDrawStateOf(sim: ParticleSimulation, transition: TransitionState): HeroDrawState {
  return {
    x: sim.heroX,
    y: sim.heroY,
    vx: sim.heroVx,
    vy: sim.heroVy,
    size: sim.heroSize,
    round: sim.heroRound,
    trail: sim.heroTrail,
    settled: settledSceneOf(transition),
    arriveMs: sim.heroArriveMs,
  };
}

export function stepSimulation(
  field: ParticleFieldData,
  sim: ParticleSimulation,
  transition: TransitionState,
  pointer: PointerState,
  elapsed: number,
  dtMs: number,
  nowMs = 0,
): void {
  const dt = Math.min(MAX_FRAME_DT_MS, Math.max(0, dtMs));
  const k = dt / 16.7;
  const liveGain = liveCandleGain(elapsed);
  const replayHold = replayHoldProgress(transition.scene / STEP_COUNT);
  const bookTime = replayHold * 16 + elapsed * 0.22;
  updateRowGain(sim.rowGain, field.rows, bookTime);

  if (sim.introActive) {
    sim.introProgress += dt / INTRO_DURATION_MS;
    if (sim.introProgress >= 1 || transition.scene > 0.3) {
      sim.introActive = false;
    }
  }

  const target: [number, number] = [0, 0];
  const from = transition.from;
  const to = transition.to;
  const moving = transition.move > 0;
  const fromColors = field.colors[from]!;
  const fromAlphas = field.alphas[from]!;
  const toColors = field.colors[to]!;
  const toAlphas = field.alphas[to]!;
  const toOrders = field.orders[to]!;
  const introOrders = field.orders[0]!;
  const hx0 = field.heroes[0]!.x;
  const hy0 = field.heroes[0]!.y;

  for (let i = 0; i < field.count; i++) {
    evaluateTarget(field, from, i, elapsed, liveGain, sim.rowGain, target);
    let tx = target[0];
    let ty = target[1];
    let ease = 0;
    if (moving) {
      ease = particleEase(transition.move, toOrders[i]!);
      if (ease > 0) {
        evaluateTarget(field, to, i, elapsed, liveGain, sim.rowGain, target);
        const dx = target[0] - tx;
        const dy = target[1] - ty;
        const arc = Math.sin(ease * Math.PI) * 0.16 * field.sign[i]!;
        tx += dx * ease - dy * arc;
        ty += dy * ease + dx * arc;
      }
    }
    if (sim.introActive) {
      const ie = smoothstep(clamp01(sim.introProgress * 1.7 - introOrders[i]! * 0.7));
      tx = hx0 + (tx - hx0) * ie;
      ty = hy0 + (ty - hy0) * ie;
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

  evaluateHeroTarget(field, from, elapsed, liveGain, replayHold, target);
  let heroTx = target[0];
  let heroTy = target[1];
  let heroEase = 0;
  if (moving) {
    heroEase = smoothstep(clamp01(transition.move * 1.5));
    evaluateHeroTarget(field, to, elapsed, liveGain, replayHold, target);
    const dx = target[0] - heroTx;
    const dy = target[1] - heroTy;
    const arc = Math.sin(heroEase * Math.PI) * 0.22;
    heroTx += dx * heroEase - dy * arc;
    heroTy += dy * heroEase + dx * arc;
  }
  sim.heroVx = (sim.heroVx + (heroTx - sim.heroX) * HERO_SPRING_STIFFNESS * k) * HERO_SPRING_DAMPING;
  sim.heroVy = (sim.heroVy + (heroTy - sim.heroY) * HERO_SPRING_STIFFNESS * k) * HERO_SPRING_DAMPING;
  sim.heroX += sim.heroVx * k;
  sim.heroY += sim.heroVy * k;
  sim.heroTrail.push(sim.heroX, sim.heroY);
  if (sim.heroTrail.length > HERO_TRAIL_MAX) {
    sim.heroTrail.splice(0, 2);
  }
  const fromHero = field.heroes[from]!;
  const toHero = field.heroes[to]!;
  const heroBlend = smoothstep(heroEase);
  sim.heroSize = fromHero.size + (toHero.size - fromHero.size) * heroBlend;
  sim.heroRound = fromHero.round + (toHero.round - fromHero.round) * heroBlend;
  const settled = settledSceneOf(transition);
  if (settled !== sim.heroLastSettled) {
    sim.heroLastSettled = settled;
    sim.heroArriveMs = nowMs;
  }
  sim.heroActiveScene = heroEase < 0.5 ? from : to;
  sim.heroTagOpacity = clamp01(1 - Math.sin(heroEase * Math.PI) * 1.6);
}
