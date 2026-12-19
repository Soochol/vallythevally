import { type RefObject, useRef } from "react";
import { type FieldLayoutSummary, useParticleField } from "./useParticleField";

interface ParticleFieldProps {
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly storyRef: RefObject<HTMLElement | null>;
  readonly progressRef: RefObject<number>;
  readonly heroTagRef: RefObject<HTMLSpanElement | null>;
  readonly onFieldLayout?: (layout: FieldLayoutSummary) => void;
}

export function ParticleField({
  containerRef,
  storyRef,
  progressRef,
  heroTagRef,
  onFieldLayout,
}: ParticleFieldProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useParticleField({
    canvasRef,
    containerRef,
    storyRef,
    progressRef,
    heroTagRef,
    onFieldLayout,
  });

  return <canvas ref={canvasRef} className="landing-field" aria-hidden="true" />;
}
