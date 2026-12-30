import { WINDOW_GAP, clamp, type Axis } from "../../layout/canvas/geometry";
import type { Side } from "../../layout/canvas/snap";
import type { WindowId } from "../../layout/kinds";
import { reducesMotion } from "../../lib/motion";

export type GrippedEdge = { window: WindowId; side: Side; edge: number; start: number; length: number };
export type EdgeGrips = { axis: Axis; at: number; edges: readonly GrippedEdge[] };

type Shape = { inset: number; along: number; length: number; width: number };
export type Drop = GrippedEdge & { at: Shape; speed: Shape; goal: Shape; opacity: number; leaving: boolean };

const PARTS = ["inset", "along", "length", "width"] as const;
const REST = { inset: 5, length: 26, width: 5 };
const BORN = { inset: -WINDOW_GAP / 2, length: 12, width: 7 };
const GONE = { inset: -WINDOW_GAP / 2, length: 10, width: 6 };
const STIFFNESS = 300;
const SPLIT_DAMPING = 0.68;
const APPEAR_RATE = 45;
const GATHER_RATE = 4;
const GATHERED_PX = 3;
const VISIBLE_OPACITY = 0.04;
const FROM_END = 8;
const PULL = { inset: 3, width: 4, length: -4 };
const STEPS = 4;
const DWELL_MS = 60;
const LONGEST_FRAME_MS = 40;
const ROOM = 24;

const outward = (side: Side): number => (side === "end" ? 1 : -1);
export const dropCenter = ({ edge, side, at }: Pick<Drop, "edge" | "side" | "at">): number => edge - outward(side) * at.inset;

const alongEdge = ({ start, length }: GrippedEdge, at: number, size: number): number => {
  const margin = Math.min(size / 2 + FROM_END, length / 2);
  return clamp(at, start + margin, start + length - margin);
};

const restingOn = (edge: GrippedEdge, at: number): Shape => {
  const length = Math.min(REST.length, edge.length * 0.6);
  return { ...REST, length, along: alongEdge(edge, at, length) };
};

export function gatherInto(drop: GrippedEdge, remaining: GrippedEdge | null, at: number): Shape {
  if (!remaining) return { ...GONE, along: at };
  const target = remaining.edge - outward(remaining.side) * REST.inset;
  return { ...GONE, inset: (drop.edge - target) * outward(drop.side), along: alongEdge(remaining, at, REST.length) };
}

const keyOf = ({ window, side }: GrippedEdge): string => `${window}:${side}`;

export function followGrips(drops: Map<string, Drop>, grips: EdgeGrips | null, lastAt: number): void {
  const held = new Set<string>();
  for (const edge of grips?.edges ?? []) {
    const key = keyOf(edge);
    held.add(key);
    const goal = restingOn(edge, grips!.at);
    const known = drops.get(key);
    if (known) Object.assign(known, edge, { goal, leaving: false });
    else drops.set(key, { ...edge, goal, at: { ...BORN, along: grips!.at }, speed: { inset: 0, along: 0, length: 0, width: 0 }, opacity: 0, leaving: false });
  }
  const at = grips?.at ?? lastAt;
  for (const [key, drop] of drops) {
    if (held.has(key) || drop.leaving) continue;
    drop.leaving = true;
    drop.goal = gatherInto(drop, grips?.edges[0] ?? null, at);
  }
}

export function stepDrop(drop: Drop, seconds: number, travel: number): boolean {
  const pull = drop.leaving ? 0 : clamp(travel, -1, 1);
  const goal: Shape = {
    ...drop.goal,
    inset: drop.goal.inset + pull * outward(drop.side) * PULL.inset,
    width: drop.goal.width + Math.abs(pull) * PULL.width,
    length: drop.goal.length + Math.abs(pull) * PULL.length,
  };
  const dt = seconds / STEPS;
  for (let step = 0; step < STEPS; step += 1) {
    for (const part of PARTS) {
      const damping = part === "along" || drop.leaving ? 1 : SPLIT_DAMPING;
      drop.speed[part] += (STIFFNESS * (goal[part] - drop.at[part]) - 2 * damping * Math.sqrt(STIFFNESS) * drop.speed[part]) * dt;
      drop.at[part] += drop.speed[part] * dt;
    }
    const gathering = drop.leaving && Math.abs(goal.inset - drop.at.inset) > GATHERED_PX;
    drop.opacity += ((drop.leaving ? 0 : 1) - drop.opacity) * Math.min(1, dt * (gathering ? GATHER_RATE : APPEAR_RATE));
  }
  return drop.leaving || drop.opacity < 0.98 || PARTS.some((part) => Math.abs(goal[part] - drop.at[part]) > 0.05 || Math.abs(drop.speed[part]) > 1);
}

function place(style: CSSStyleDeclaration, axis: Axis, across: number, along: number, width: number, length: number) {
  const [x, y, w, h] = axis === "x" ? [across, along, width, length] : [along, across, length, width];
  style.width = `${w}px`;
  style.height = `${h}px`;
  style.transform = `translate(${x}px, ${y}px)`;
}

export function createEdgeDrops(host: HTMLElement, axis: Axis) {
  const drops = new Map<string, Drop>();
  const elements = new Map<string, HTMLElement>();
  let latest: EdgeGrips | null = null;
  let lastAt = 0;
  let dwell: ReturnType<typeof setTimeout> | null = null;
  let frame = 0;
  let before = 0;
  let travel = 0;
  let heldEdge: number | null = null;

  const paint = () => {
    host.hidden = drops.size === 0;
    if (drops.size === 0) return;
    const all = [...drops.values()];
    const across = Math.min(...all.map((drop) => Math.min(drop.edge, dropCenter(drop)))) - ROOM;
    const along = Math.min(...all.map((drop) => drop.at.along - drop.at.length / 2)) - ROOM;
    const width = Math.max(...all.map((drop) => Math.max(drop.edge, dropCenter(drop)))) + ROOM - across;
    const length = Math.max(...all.map((drop) => drop.at.along + drop.at.length / 2)) + ROOM - along;
    place(host.style, axis, across, along, width, length);
    for (const [key, drop] of drops) {
      let element = elements.get(key);
      if (!element) {
        element = document.createElement("div");
        element.className = "edge-drop";
        element.dataset.edgeDrop = drop.window;
        host.append(element);
        elements.set(key, element);
      }
      element.toggleAttribute("data-leaving", drop.leaving);
      element.style.opacity = String(drop.opacity);
      const w = Math.max(0, drop.at.width);
      const l = Math.max(0, drop.at.length);
      place(element.style, axis, dropCenter(drop) - w / 2 - across, drop.at.along - l / 2 - along, w, l);
    }
  };
  const settleNow = () => {
    for (const [key, drop] of drops) {
      if (drop.leaving) remove(key);
      else Object.assign(drop, { at: { ...drop.goal }, opacity: 1 });
    }
  };
  const remove = (key: string) => {
    drops.delete(key);
    elements.get(key)?.remove();
    elements.delete(key);
  };
  const tick = (now: number) => {
    const elapsed = clamp(now - before, 1, LONGEST_FRAME_MS);
    before = now;
    const edge = latest?.edges[0]?.edge ?? null;
    const speed = edge !== null && heldEdge !== null ? (edge - heldEdge) / elapsed : 0;
    heldEdge = edge;
    travel += (speed - travel) * Math.min(1, elapsed / LONGEST_FRAME_MS);
    let moving = Math.abs(travel) > 0.01;
    for (const [key, drop] of drops) {
      if (stepDrop(drop, elapsed / 1000, travel)) moving = true;
      if (drop.leaving && drop.opacity < VISIBLE_OPACITY) remove(key);
    }
    paint();
    frame = moving && drops.size > 0 ? requestAnimationFrame(tick) : 0;
  };
  const update = () => {
    followGrips(drops, latest, lastAt);
    if (reducesMotion()) settleNow();
    else if (frame === 0 && drops.size > 0) {
      before = performance.now();
      heldEdge = latest?.edges[0]?.edge ?? null;
      travel = 0;
      frame = requestAnimationFrame(tick);
    }
    paint();
  };
  const stopDwelling = () => {
    if (dwell !== null) clearTimeout(dwell);
    dwell = null;
  };

  return {
    follow(grips: EdgeGrips | null, dragging: boolean) {
      if (latest === null && grips === null) return;
      latest = grips;
      if (grips) lastAt = grips.at;
      if (grips && !dragging && drops.size === 0) {
        dwell ??= setTimeout(() => { dwell = null; update(); }, DWELL_MS);
        return;
      }
      stopDwelling();
      update();
    },
    stop() {
      stopDwelling();
      cancelAnimationFrame(frame);
      frame = 0;
      for (const key of [...drops.keys()]) remove(key);
      host.hidden = true;
    },
  };
}
