import type { Market } from "../../../api/generated/Market";

const STEPS = 14;
const SHOULDER = 0.6;
const HALF_BEAM_SHARE = 42;
const BUTTON_CENTER: Record<Market, number> = { kospi: 25, kosdaq: 75 };
const HALF_PICKER_IN_BUTTONS = 2;

const rounded = (value: number): number => Math.round(value * 1000) / 1000;

function edgePoint(topPercent: number, column: string, progress: number): string {
  const across = progress * progress * (3 - 2 * progress);
  const down = 3 * progress * (1 - progress) * SHOULDER + progress ** 3;
  return `calc(${rounded(topPercent * (1 - across))}% + (${column}) * ${rounded(across)}) ${rounded(down * 100)}%`;
}

function lightShape(from: number, to: number, leftColumn: string, rightColumn: string): string {
  const steps = Array.from({ length: STEPS + 1 }, (_, index) => index / STEPS);
  const left = steps.map((progress) => edgePoint(from, leftColumn, progress));
  const right = steps.map((progress) => edgePoint(to, rightColumn, progress));
  return `polygon(${[...left, ...right.reverse()].join(", ")})`;
}

export function marketLightShape(market: Market): string {
  const center = BUTTON_CENTER[market];
  const half = HALF_BEAM_SHARE / HALF_PICKER_IN_BUTTONS;
  return lightShape(center - half, center + half, "50% - var(--rv-column) / 2", "50% + var(--rv-column) / 2");
}

export const MOOD_LIGHT_SHAPE = lightShape(35, 65, "0%", "100%");
