import { type RefObject, useRef } from "react";
import { useParticleField } from "./useParticleField";

interface ParticleFieldProps {
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly storyRef: RefObject<HTMLElement | null>;
  readonly progressRef: RefObject<number>;
  readonly clockRef: RefObject<HTMLSpanElement | null>;
}

export function ParticleField({ containerRef, storyRef, progressRef, clockRef }: ParticleFieldProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useParticleField({
    canvasRef,
    containerRef,
    storyRef,
    progressRef,
    clockRef,
    enabled: true,
  });

  return <canvas ref={canvasRef} className="landing-field" aria-hidden="true" />;
}
