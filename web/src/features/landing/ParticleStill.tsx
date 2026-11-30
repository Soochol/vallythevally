import { useLayoutEffect, useRef } from "react";
import { drawStaticForm, observeThemeChanges, readParticlePalette } from "./particleCanvas";

interface ParticleStillProps {
  readonly formIndex: number;
}

export function ParticleStill({ formIndex }: ParticleStillProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useLayoutEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let palette = readParticlePalette();
    const render = () => {
      drawStaticForm(canvas, formIndex, palette);
    };
    const resizeObserver = new ResizeObserver(render);
    resizeObserver.observe(canvas);
    const stopThemeObserver = observeThemeChanges(() => {
      palette = readParticlePalette();
      render();
    });
    render();
    return () => {
      resizeObserver.disconnect();
      stopThemeObserver();
    };
  }, [formIndex]);

  return <canvas ref={canvasRef} className="landing-still" aria-hidden="true" />;
}
