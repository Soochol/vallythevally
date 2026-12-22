import { useEffect, useRef, useState } from "react";
import type { Direction } from "../../lib/format";
import { buildHeroParticles, type ChartPoint, easeOutQuart, type IntradayChartGeometry } from "./homeModel";

const PARTICLE_MS = 1800;
const PARTICLE_DENSITY = 1.1;
const PARTICLE_CAP = 1400;
const DPR_CAP = 2;
const DIRECTION_TOKEN: Record<Direction, string> = { up: "--up", down: "--down", flat: "--text-2" };

function readToken(element: Element, token: string): string {
  return getComputedStyle(element).getPropertyValue(token).trim();
}

function runParticles(
  canvas: HTMLCanvasElement,
  points: readonly ChartPoint[],
  width: number,
  height: number,
  direction: Direction,
  onDone: () => void,
): () => void {
  const context = canvas.getContext("2d");
  if (context === null) {
    onDone();
    return () => {};
  }
  const ratio = Math.min(DPR_CAP, window.devicePixelRatio || 1);
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  const lineInk = readToken(canvas, DIRECTION_TOKEN[direction]);
  const dustInk = readToken(canvas, "--text-3");
  const accentInk = readToken(canvas, "--up");
  const particles = buildHeroParticles(
    points,
    Math.min(PARTICLE_CAP, Math.round(width * PARTICLE_DENSITY)),
    width,
    height,
    points.length,
  );
  const startedAt = performance.now();
  let frame = 0;
  const draw = (now: number) => {
    const progress = Math.min(1, (now - startedAt) / PARTICLE_MS);
    context.clearRect(0, 0, width, height);
    for (const particle of particles) {
      const local = Math.min(1, Math.max(0, (progress - particle.delay) / (1 - particle.delay)));
      const eased = easeOutQuart(local);
      const x = particle.startX + (particle.targetX - particle.startX) * eased;
      const y = particle.startY + (particle.targetY - particle.startY) * eased;
      context.globalAlpha = 0.35 + eased * 0.6;
      context.fillStyle = particle.accent ? accentInk : eased > 0.92 ? lineInk : dustInk;
      context.fillRect(x, y, particle.size, particle.size);
    }
    if (progress < 1) frame = requestAnimationFrame(draw);
    else onDone();
  };
  frame = requestAnimationFrame(draw);
  return () => cancelAnimationFrame(frame);
}

export interface HomeHeroChartProps {
  readonly geometry: IntradayChartGeometry;
  readonly width: number;
  readonly height: number;
  readonly direction: Direction;
  readonly label: string;
  readonly animate: boolean;
}

export function HomeHeroChart({ geometry, width, height, direction, label, animate }: HomeHeroChartProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [settled, setSettled] = useState(!animate);
  const latest = useRef({ geometry, width, height, direction });
  latest.current = { geometry, width, height, direction };

  useEffect(() => {
    if (!animate) setSettled(true);
  }, [animate]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (settled || canvas === null || geometry.empty) return;
    const start = latest.current;
    return runParticles(canvas, start.geometry.points, start.width, start.height, start.direction, () => setSettled(true));
  }, [settled, geometry.empty]);

  return (
    <div className="home-hero-plot" data-settled={settled ? "true" : "false"}>
      <svg
        className="home-intraday-svg"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={label}
        data-direction={direction}
      >
        {geometry.baselineY !== null && (
          <line className="home-intraday-base" x1={0} x2={width} y1={geometry.baselineY} y2={geometry.baselineY} />
        )}
        <path className="home-intraday-area" d={geometry.areaPath} />
        <path className="home-intraday-line" d={geometry.linePath} vectorEffect="non-scaling-stroke" />
        {geometry.endX !== null && geometry.endY !== null && (
          <>
            <circle className="home-intraday-pulse" cx={geometry.endX} cy={geometry.endY} r={8} />
            <circle className="home-intraday-dot" cx={geometry.endX} cy={geometry.endY} r={4} />
          </>
        )}
      </svg>
      {!settled && <canvas ref={canvasRef} className="home-hero-particles" aria-hidden="true" />}
    </div>
  );
}
