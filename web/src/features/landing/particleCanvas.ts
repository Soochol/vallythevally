import {
  ALPHAS,
  BUCKET_COUNT,
  buildSingleForm,
  DPR_CAP,
  type HeroDrawState,
  stillParticleCount,
  updateRowGain,
} from "./particleField";
import { REPLAY_SCENE_INDEX } from "./scrollProgress";

export type ParticlePalette = readonly [string, string, string];

const STILL_PAD = 20;
const STILL_COMPACT_BREAKPOINT = 450;

export function readParticlePalette(root: Element = document.documentElement): ParticlePalette {
  const css = getComputedStyle(root);
  return [
    css.getPropertyValue("--text-2").trim(),
    css.getPropertyValue("--up").trim(),
    css.getPropertyValue("--down").trim(),
  ];
}

export function observeThemeChanges(onChange: () => void, root: Element = document.documentElement): () => void {
  const observer = new MutationObserver(() => onChange());
  observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
  return () => observer.disconnect();
}

export function drawParticleBuckets(
  ctx: CanvasRenderingContext2D,
  count: number,
  px: Float32Array,
  py: Float32Array,
  size: Float32Array,
  bucket: Uint8Array,
  palette: ParticlePalette,
  sizeScale: number,
  gain: number,
): void {
  for (let b = 0; b < BUCKET_COUNT; b++) {
    const color = palette[(b / 3) | 0] ?? "";
    if (!color) continue;
    ctx.fillStyle = color;
    ctx.globalAlpha = ALPHAS[b % 3]! * gain;
    ctx.beginPath();
    for (let i = 0; i < count; i++) {
      if (bucket[i] !== b) continue;
      const side = size[i]! * sizeScale;
      ctx.rect(px[i]! - side * 0.5, py[i]! - side * 0.5, side, side);
    }
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

export function drawHeroParticle(
  ctx: CanvasRenderingContext2D,
  hero: HeroDrawState,
  upColor: string,
  nowMs: number,
  showPulse: boolean,
): void {
  if (!upColor) return;
  const speed = Math.hypot(hero.vx, hero.vy);
  if (speed > 1.2 && hero.trail.length > 4) {
    ctx.strokeStyle = upColor;
    ctx.lineWidth = 1.5;
    for (let t = 2; t < hero.trail.length; t += 2) {
      ctx.globalAlpha = (t / hero.trail.length) * 0.5 * Math.min(1, speed / 6);
      ctx.beginPath();
      ctx.moveTo(hero.trail[t - 2]!, hero.trail[t - 1]!);
      ctx.lineTo(hero.trail[t]!, hero.trail[t + 1]!);
      ctx.stroke();
    }
  }
  if (hero.settled >= 0 && showPulse) {
    const age = (nowMs - hero.arriveMs) / 1000;
    const cycle = age / 1.1;
    if (cycle >= 0 && cycle < 3) {
      const phase = cycle % 1;
      ctx.globalAlpha = (1 - phase) * 0.7;
      ctx.strokeStyle = upColor;
      ctx.lineWidth = 1;
      const radius = hero.size * 0.5 + 4 + phase * 22;
      if (hero.round > 0.5) {
        ctx.beginPath();
        ctx.arc(hero.x, hero.y, radius, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        ctx.strokeRect(hero.x - radius, hero.y - radius, radius * 2, radius * 2);
      }
    }
  }
  ctx.globalAlpha = 1;
  ctx.fillStyle = upColor;
  ctx.beginPath();
  if (hero.round > 0.02 && typeof ctx.roundRect === "function") {
    ctx.roundRect(
      hero.x - hero.size / 2,
      hero.y - hero.size / 2,
      hero.size,
      hero.size,
      (hero.size / 2) * hero.round,
    );
  } else if (hero.round > 0.5) {
    ctx.arc(hero.x, hero.y, hero.size / 2, 0, Math.PI * 2);
  } else {
    ctx.rect(hero.x - hero.size / 2, hero.y - hero.size / 2, hero.size, hero.size);
  }
  ctx.fill();
  if (hero.round < 0.98) {
    ctx.globalAlpha = 0.45 * (1 - hero.round);
    ctx.strokeStyle = upColor;
    ctx.lineWidth = 1;
    ctx.strokeRect(hero.x - hero.size / 2 - 4, hero.y - hero.size / 2 - 4, hero.size + 8, hero.size + 8);
    ctx.globalAlpha = 1;
  }
}

export function drawStaticForm(canvas: HTMLCanvasElement, formIndex: number, palette: ParticlePalette): void {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  const dpr = Math.min(DPR_CAP, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * dpr);
  canvas.height = Math.round(height * dpr);
  const count = stillParticleCount(width, height);
  const stageWidth = Math.max(1, width - STILL_PAD * 2);
  const stageHeight = Math.max(1, height - STILL_PAD * 2);
  const form = buildSingleForm(formIndex, {
    width,
    height,
    stage: { x: STILL_PAD, y: STILL_PAD, w: stageWidth, h: stageHeight },
    count,
    compact: width < STILL_COMPACT_BREAKPOINT,
  });

  const replayHold = formIndex === REPLAY_SCENE_INDEX ? 0.5 : 0;
  const sx = new Float32Array(count);
  const sy = new Float32Array(count);
  const sb = new Uint8Array(count);
  if (form.rowOf && form.depthDx) {
    const rowGain = new Float32Array(32);
    updateRowGain(rowGain, form.rows, replayHold * 16);
    for (let i = 0; i < count; i++) {
      const row = form.rowOf[i]!;
      sx[i] = row < form.rows * 2 ? form.depthCx + form.depthDx[i]! * (rowGain[row] ?? 1) : form.xs[i]!;
      sy[i] = form.ys[i]!;
      sb[i] = form.colors[i]! * 3 + form.alphas[i]!;
    }
  } else {
    for (let i = 0; i < count; i++) {
      sx[i] = form.xs[i]!;
      sy[i] = form.ys[i]!;
      sb[i] = form.colors[i]! * 3 + form.alphas[i]!;
    }
  }

  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  drawParticleBuckets(ctx, count, sx, sy, form.size, sb, palette, form.sizeScale * 0.8, 1);

  const heroX = form.timeline
    ? form.timeline.x0 + (form.timeline.x1 - form.timeline.x0) * (0.08 + 0.84 * replayHold)
    : form.hero.x;
  drawHeroParticle(
    ctx,
    {
      x: heroX,
      y: form.hero.y,
      vx: 0,
      vy: 0,
      size: form.hero.size,
      round: form.hero.round,
      trail: [],
      settled: formIndex,
      arriveMs: 0,
    },
    palette[1],
    0,
    false,
  );
}
