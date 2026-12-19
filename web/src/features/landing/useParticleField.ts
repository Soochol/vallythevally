import { type RefObject, useEffect, useRef } from "react";
import { drawHeroParticle, drawParticleBuckets, observeThemeChanges, readParticlePalette } from "./particleCanvas";
import {
  buildParticleField,
  createSimulation,
  DPR_CAP,
  heroDrawStateOf,
  MAX_FRAME_DT_MS,
  NARROW_BREAKPOINT,
  particleCount,
  type ParticleFieldData,
  type ParticleSimulation,
  resolveHeroTagText,
  stageRect,
  stepSimulation,
  transitionOf,
} from "./particleField";

export interface FieldLayoutSummary {
  readonly annotations: ParticleFieldData["annotations"];
  readonly heroes: ParticleFieldData["heroes"];
}

export interface UseParticleFieldOptions {
  readonly canvasRef: RefObject<HTMLCanvasElement | null>;
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly storyRef: RefObject<HTMLElement | null>;
  readonly progressRef: RefObject<number>;
  readonly heroTagRef: RefObject<HTMLSpanElement | null>;
  readonly onFieldLayout?: (layout: FieldLayoutSummary) => void;
}

const DEFAULT_FRAME_DT_MS = 16.7;

function applyHeroTag(
  tag: HTMLSpanElement | null,
  width: number,
  x: number,
  y: number,
  text: string,
  opacity: number,
): void {
  if (!tag) return;
  if (tag.textContent !== text) tag.textContent = text;
  const resolvedOpacity = text ? opacity : 0;
  const flip = x > width - 120;
  const below = y < 110;
  tag.style.opacity = resolvedOpacity.toFixed(2);
  tag.style.transform = `translate(${Math.round(x + (flip ? -14 : 14))}px,${Math.round(y + (below ? 14 : -30))}px)${flip ? " translateX(-100%)" : ""}`;
}

export function useParticleField({
  canvasRef,
  containerRef,
  storyRef,
  progressRef,
  heroTagRef,
  onFieldLayout,
}: UseParticleFieldOptions): void {
  const onFieldLayoutRef = useRef(onFieldLayout);
  onFieldLayoutRef.current = onFieldLayout;

  useEffect(() => {
    const canvas = canvasRef.current;
    const scroller = containerRef.current;
    const story = storyRef.current;
    const pin = story?.parentElement;
    if (!canvas || !scroller || !story || !pin) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const tagEl = heroTagRef.current;
    if (tagEl) tagEl.dataset.live = "1";

    let palette = readParticlePalette();
    let width = 0;
    let height = 0;
    let dpr = 1;
    let field: ParticleFieldData | null = null;
    let sim: ParticleSimulation | null = null;
    let frame = 0;
    let lastTimestamp = 0;
    let elapsed = 0;
    let firstBuild = true;
    const pointer = { active: false, x: 0, y: 0 };

    const storyOnScreen = () => scroller.scrollTop < pin.offsetTop + pin.offsetHeight;

    const stopLoop = () => {
      if (frame) {
        cancelAnimationFrame(frame);
        frame = 0;
      }
      lastTimestamp = 0;
    };

    const resize = () => {
      const nextWidth = story.clientWidth;
      const nextHeight = story.clientHeight;
      if (!nextWidth || !nextHeight) return;
      const nextDpr = Math.min(DPR_CAP, window.devicePixelRatio || 1);
      if (field !== null && nextWidth === width && nextHeight === height && nextDpr === dpr) return;
      width = nextWidth;
      height = nextHeight;
      dpr = nextDpr;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      const count = particleCount(width, height);
      field = buildParticleField({
        width,
        height,
        stage: stageRect(width, height),
        count,
        compact: width < NARROW_BREAKPOINT,
      });
      onFieldLayoutRef.current?.({ annotations: field.annotations, heroes: field.heroes });
      const initialForm = transitionOf(progressRef.current).from;
      const burst = firstBuild && progressRef.current < 0.01;
      firstBuild = false;
      sim = createSimulation(field, initialForm, burst);
      applyHeroTag(
        heroTagRef.current,
        width,
        sim.heroX,
        sim.heroY,
        resolveHeroTagText(sim.heroActiveScene, field, progressRef.current),
        sim.heroTagOpacity,
      );
    };

    const drawFrame = (now: number) => {
      frame = 0;
      if (!field || !sim || document.hidden || !storyOnScreen()) {
        lastTimestamp = 0;
        return;
      }
      const dtMs = lastTimestamp === 0
        ? DEFAULT_FRAME_DT_MS
        : Math.min(MAX_FRAME_DT_MS, Math.max(0, now - lastTimestamp));
      lastTimestamp = now;
      elapsed += dtMs / 1000;
      const transition = transitionOf(progressRef.current);
      stepSimulation(field, sim, transition, pointer, elapsed, dtMs, now);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, width, height);
      drawParticleBuckets(
        ctx,
        field.count,
        sim.px,
        sim.py,
        field.size,
        sim.bucket,
        palette,
        transition.sizeScale,
        transition.gain,
      );
      drawHeroParticle(ctx, heroDrawStateOf(sim, transition), palette[1], now, true);
      applyHeroTag(
        heroTagRef.current,
        width,
        sim.heroX,
        sim.heroY,
        resolveHeroTagText(sim.heroActiveScene, field, progressRef.current),
        sim.heroTagOpacity,
      );
      schedule();
    };

    const schedule = () => {
      if (document.hidden || !storyOnScreen()) {
        stopLoop();
        return;
      }
      if (!frame) frame = requestAnimationFrame(drawFrame);
    };

    const onResize = () => {
      resize();
      schedule();
    };
    const onScroll = () => {
      schedule();
    };
    const onVisibilityChange = () => {
      schedule();
    };
    const onPointerMove = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const rect = canvas.getBoundingClientRect();
      pointer.active = true;
      pointer.x = event.clientX - rect.left;
      pointer.y = event.clientY - rect.top;
    };
    const onPointerLeave = () => {
      pointer.active = false;
    };

    const resizeObserver = new ResizeObserver(onResize);
    resizeObserver.observe(story);
    const stopThemeObserver = observeThemeChanges(() => {
      palette = readParticlePalette();
    });

    scroller.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    document.addEventListener("visibilitychange", onVisibilityChange);
    story.addEventListener("pointermove", onPointerMove);
    story.addEventListener("pointerleave", onPointerLeave);

    resize();
    schedule();

    return () => {
      stopLoop();
      if (tagEl) delete tagEl.dataset.live;
      resizeObserver.disconnect();
      stopThemeObserver();
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      story.removeEventListener("pointermove", onPointerMove);
      story.removeEventListener("pointerleave", onPointerLeave);
    };
  }, [canvasRef, containerRef, storyRef, progressRef, heroTagRef]);
}
