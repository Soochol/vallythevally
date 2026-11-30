import {
  ALPHAS,
  BUCKET_COUNT,
  buildParticleField,
  DPR_CAP,
  evaluateTarget,
  FORM_SIZE,
  stillParticleCount,
  updateRowGain,
} from "./particleField";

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
  observer.observe(root, { attributes: true, attributeFilter: ["data-theme", "data-style"] });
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
  const field = buildParticleField({
    width,
    height,
    stage: { x: STILL_PAD, y: STILL_PAD, w: stageWidth, h: stageHeight },
    count,
    compact: width < STILL_COMPACT_BREAKPOINT,
    spanFullWidth: false,
  });
  const form = Math.max(0, Math.min(field.xs.length - 1, formIndex));
  const rowGain = new Float32Array(32);
  updateRowGain(rowGain, field.rows, 0);
  const sx = new Float32Array(count);
  const sy = new Float32Array(count);
  const sb = new Uint8Array(count);
  const formColors = field.colors[form]!;
  const formAlphas = field.alphas[form]!;
  const target: [number, number] = [0, 0];
  for (let i = 0; i < count; i++) {
    evaluateTarget(field, form, i, 0, rowGain, target);
    sx[i] = target[0];
    sy[i] = target[1];
    sb[i] = formColors[i]! * 3 + formAlphas[i]!;
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  drawParticleBuckets(ctx, count, sx, sy, field.size, sb, palette, (FORM_SIZE[form] ?? 1) * 0.8, 1);
}
