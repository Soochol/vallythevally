export const NON_DEPTH_ROW = 254;
export const MIDPOINT_ROW = 255;

export interface StageRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export interface DiagramAnnotation {
  readonly x: number;
  readonly y: number;
  readonly label: string;
  readonly sub?: string;
  readonly align: "left" | "right" | "center";
  readonly tone?: "up" | "down" | "dim";
}

export interface HeroAnchor {
  readonly x: number;
  readonly y: number;
  readonly size: number;
  readonly round: number;
  readonly metricTag?: string;
}

export interface TimelineSpan {
  readonly x0: number;
  readonly x1: number;
  readonly y: number;
}

export interface ParticleFieldOptions {
  readonly width: number;
  readonly height: number;
  readonly stage: StageRect;
  readonly count: number;
  readonly compact: boolean;
}

export interface FormSlotWriter {
  readonly width: number;
  readonly height: number;
  readonly stage: StageRect;
  readonly count: number;
  readonly compact: boolean;
  readonly put: (index: number, x: number, y: number, color: number, alpha: number, order: number) => void;
  readonly setHero: (anchor: HeroAnchor) => void;
  readonly addAnnotation: (annotation: DiagramAnnotation) => void;
}

export interface CandleFormExtras {
  readonly live: Uint8Array;
  readonly liveOpenY: number;
}

export interface OrderBookFormExtras {
  readonly rows: number;
  readonly rowOf: Uint8Array;
  readonly depthDx: Float32Array;
  readonly depthCx: number;
  readonly timeline: TimelineSpan;
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return clamp(value, 0, 1);
}

export function snap(value: number): number {
  return Math.round(value / 3) * 3;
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

export function curveOf(points: readonly (readonly [number, number])[]): (u: number) => number {
  return (u: number) => {
    let k = 0;
    while (k < points.length - 2 && u > points[k + 1]![0]) {
      k += 1;
    }
    const a = points[k]!;
    const b = points[k + 1]!;
    const t = clamp01((u - a[0]) / ((b[0] - a[0]) || 1));
    const ease = (1 - Math.cos(t * Math.PI)) / 2;
    return a[1] + (b[1] - a[1]) * ease;
  };
}
