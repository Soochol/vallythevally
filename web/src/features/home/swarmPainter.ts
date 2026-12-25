import { signedRate } from "../market-page/marketFormat";
import type { HomeStock } from "./homeStocks";
import { layoutSwarm, NARROW_TICKS, NARROW_WIDTH_PX, nearestNode, rateOffset, rateTickLabel, rateX, type SwarmAxis, swarmAxis, type SwarmNode, WIDE_TICKS } from "./swarmLayout";

const INTRO_MS = 2100;
const SETTLE_MS = 700;
const MAX_DELAY = 0.34;
const INTRO_FLATTEN = 0.35;
const GLOW_SCALE = 12;
const GLOW_BLUR_PX = 26;
const ORB_RADIUS_PX = 13;
const LABEL_RADIUS_PX = 22.5;
const MIN_LABEL_PX = 9.5;
const HOVER_SLACK_PX = 9;
const AXIS_ROOM_PX = 62;
const GLOW_FADE_PX = 44;
const BEYOND_LABEL = "제한폭 밖";
const AXIS_BREAK_HALF_PX = 5;
const AXIS_GAP_PX = 14;
const FULL_CIRCLE = Math.PI * 2;

const PALETTE = {
  orbUp: "--home-orb-up",
  orbDown: "--home-orb-down",
  up: "--up",
  down: "--down",
  glowUp: "--tile-up",
  glowDown: "--tile-down",
  ink: "--tile-ink-strong",
  flat: "--home-flat",
  grid: "--home-grid",
  text: "--text",
  axis: "--text-3",
} as const;

type Palette = Readonly<Record<keyof typeof PALETTE, string>>;

interface Dot extends SwarmNode {
  readonly fromX: number;
  readonly fromY: number;
  readonly fromR: number;
  readonly delay: number;
}

export interface SwarmScene {
  readonly stocks: readonly HomeStock[];
  readonly width: number;
  readonly height: number;
  readonly top: number;
}

export type SwarmMotion = "intro" | "settle" | "still";

export interface SwarmPainter {
  show(scene: SwarmScene, motion: SwarmMotion): void;
  repaint(): void;
  nodeAt(x: number, y: number): SwarmNode | null;
  restingNode(code: string): SwarmNode | null;
  focus(code: string | null): void;
  destroy(): void;
}

const easeOutQuart = (progress: number): number => 1 - (1 - Math.min(1, Math.max(0, progress))) ** 4;

const introDelay = (stock: HomeStock, index: number): number =>
  (1 - Math.abs(rateOffset(stock.rate))) * 0.12 + (((index * 7919) % 97) / 97) * 0.22;

export function createSwarmPainter(canvas: HTMLCanvasElement, onSettled: (settled: boolean) => void): SwarmPainter {
  const context = canvas.getContext("2d")!;
  const glow = document.createElement("canvas");
  const glowContext = glow.getContext("2d")!;
  let palette = readPalette();
  let font = getComputedStyle(canvas).fontFamily;
  let glowStrength = readGlow();
  let scene: SwarmScene = { stocks: [], width: 0, height: 0, top: 0 };
  let dots: readonly Dot[] = [];
  let drawn: readonly SwarmNode[] = [];
  let ratio = 1;
  let axisY = 0;
  let centerY = 0;
  let axis: SwarmAxis = swarmAxis([], 0);
  let startedAt = 0;
  let duration = 0;
  let running: SwarmMotion = "still";
  let focused: string | null = null;
  let frame = 0;

  function readPalette(): Palette {
    const style = getComputedStyle(canvas);
    return Object.fromEntries(Object.entries(PALETTE).map(([key, token]) => [key, style.getPropertyValue(token).trim()])) as Palette;
  }

  function readGlow(): number {
    return Number.parseFloat(getComputedStyle(canvas).getPropertyValue("--home-glow")) || 0;
  }

  function circle(target: CanvasRenderingContext2D, x: number, y: number, r: number): void {
    target.beginPath();
    target.arc(x, y, r, 0, FULL_CIRCLE);
    target.fill();
  }

  function paintGlow(): void {
    glowContext.clearRect(0, 0, glow.width, glow.height);
    for (const { stock, x, y, r } of drawn) {
      if (stock.rate === 0) continue;
      glowContext.globalAlpha = Math.min(1, 0.3 + Math.abs(stock.rate) / 9);
      glowContext.fillStyle = stock.rate > 0 ? palette.glowUp : palette.glowDown;
      circle(glowContext, x / GLOW_SCALE, y / GLOW_SCALE, (r * 1.35 + 5) / GLOW_SCALE);
    }
    context.save();
    context.globalAlpha = glowStrength * (focused === null ? 1 : 0.45);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    if ("filter" in context) context.filter = `blur(${GLOW_BLUR_PX * ratio}px)`;
    context.drawImage(glow, 0, 0, scene.width, scene.height);
    context.restore();
    fadeGlowEdges();
  }

  function fadeGlowEdges(): void {
    const { width, height } = scene;
    const edges = [
      { from: [0, 0], to: [GLOW_FADE_PX, 0], box: [0, 0, GLOW_FADE_PX, height] },
      { from: [width, 0], to: [width - GLOW_FADE_PX, 0], box: [width - GLOW_FADE_PX, 0, GLOW_FADE_PX, height] },
      { from: [0, 0], to: [0, GLOW_FADE_PX], box: [0, 0, width, GLOW_FADE_PX] },
    ] as const;
    context.save();
    context.globalCompositeOperation = "destination-out";
    for (const { from, to, box } of edges) {
      const fade = context.createLinearGradient(from[0], from[1], to[0], to[1]);
      fade.addColorStop(0, palette.text);
      fade.addColorStop(1, "transparent");
      context.fillStyle = fade;
      context.fillRect(box[0], box[1], box[2], box[3]);
    }
    context.restore();
  }

  function paintAxis(): void {
    context.font = `500 12px ${font}`;
    context.textAlign = "center";
    context.textBaseline = "top";
    for (const tick of scene.width < NARROW_WIDTH_PX ? NARROW_TICKS : WIDE_TICKS) {
      const x = rateX(axis, tick);
      context.fillStyle = palette.grid;
      context.fillRect(Math.round(x), tick === 0 ? axisY : axisY - 6, 1, 6);
      context.fillStyle = palette.axis;
      context.fillText(rateTickLabel(tick), x, axisY + 9);
    }
    context.fillStyle = palette.grid;
    context.fillRect(axis.centerX - axis.halfWidth, axisY, axis.halfWidth * 2, 1);
    if (axis.beyondUpX !== null) paintBeyond(axis.beyondUpX, axis.centerX + axis.halfWidth);
    if (axis.beyondDownX !== null) paintBeyond(axis.beyondDownX, axis.centerX - axis.halfWidth);
  }

  function paintBeyond(beyondX: number, limitX: number): void {
    const middle = (beyondX + limitX) / 2;
    context.strokeStyle = palette.axis;
    context.lineWidth = 1;
    context.beginPath();
    for (const x of [middle - AXIS_BREAK_HALF_PX, middle + AXIS_BREAK_HALF_PX]) {
      context.moveTo(x - AXIS_BREAK_HALF_PX / 2, axisY + AXIS_BREAK_HALF_PX);
      context.lineTo(x + AXIS_BREAK_HALF_PX / 2, axisY - AXIS_BREAK_HALF_PX);
    }
    context.stroke();
    context.fillStyle = palette.axis;
    context.fillText(BEYOND_LABEL, beyondX, axisY + 9);
  }

  function fittedName(name: string, maxWidth: number): string {
    if (context.measureText(name).width <= maxWidth) return name;
    let short = name;
    while (short.length > 2 && context.measureText(`${short}…`).width > maxWidth) short = short.slice(0, -1);
    return `${short}…`;
  }

  function paintLabel({ stock, x, y, r }: SwarmNode): void {
    const maxWidth = r * 1.72;
    let size = Math.min(r * 0.34, 20);
    context.fillStyle = palette.ink;
    context.font = `600 ${size}px ${font}`;
    const width = context.measureText(stock.name).width;
    if (width > maxWidth) {
      size = Math.max(MIN_LABEL_PX, (size * maxWidth) / width);
      context.font = `600 ${size}px ${font}`;
    }
    context.fillText(fittedName(stock.name, maxWidth), x, y - size * 0.55);
    context.font = `500 ${Math.max(MIN_LABEL_PX, Math.min(size * 0.86, r * 0.3))}px ${font}`;
    context.fillText(signedRate(stock.rate), x, y + size * 0.62);
  }

  function dotColor(rate: number, orb: boolean): string {
    if (rate === 0) return palette.flat;
    if (rate > 0) return orb ? palette.orbUp : palette.up;
    return orb ? palette.orbDown : palette.down;
  }

  function dotAlpha(node: SwarmNode, orb: boolean): number {
    if (focused !== null) return node.stock.code === focused ? 1 : 0.2;
    return orb || node.stock.rate === 0 ? 1 : Math.min(1, 0.55 + Math.abs(node.stock.rate) / 8);
  }

  function paintDots(): void {
    context.textAlign = "center";
    context.textBaseline = "middle";
    for (const node of drawn) {
      const orb = node.r > ORB_RADIUS_PX;
      context.globalAlpha = dotAlpha(node, orb);
      context.fillStyle = dotColor(node.stock.rate, orb);
      circle(context, node.x, node.y, node.r);
      if (node.r > LABEL_RADIUS_PX) paintLabel(node);
    }
    context.globalAlpha = 1;
  }

  function paintFocus(): void {
    const node = focused === null ? undefined : drawn.find((candidate) => candidate.stock.code === focused);
    if (node === undefined) return;
    context.strokeStyle = palette.text;
    context.lineWidth = 2;
    context.beginPath();
    context.arc(node.x, node.y, Math.max(node.r, 3) + 3, 0, FULL_CIRCLE);
    context.stroke();
    context.globalAlpha = 0.5;
    context.lineWidth = 1;
    context.beginPath();
    context.moveTo(node.x, node.y + node.r + 4);
    context.lineTo(node.x, axisY);
    context.stroke();
    context.globalAlpha = 1;
  }

  function paint(now: number): void {
    frame = 0;
    const progress = duration === 0 ? 1 : Math.min(1, (now - startedAt) / duration);
    drawn = dots.map((dot) => {
      const eased = progress === 1 ? 1 : easeOutQuart((progress - dot.delay) / (1 - MAX_DELAY));
      return {
        stock: dot.stock,
        x: dot.fromX + (dot.x - dot.fromX) * eased,
        y: dot.fromY + (dot.y - dot.fromY) * eased,
        r: dot.fromR + (dot.r - dot.fromR) * eased,
      };
    });
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, scene.width, scene.height);
    paintGlow();
    paintAxis();
    paintDots();
    paintFocus();
    if (progress < 1) schedule();
    else {
      duration = 0;
      onSettled(true);
    }
  }

  function schedule(): void {
    if (frame === 0) frame = requestAnimationFrame(paint);
  }

  function resize(): void {
    ratio = Math.min(window.devicePixelRatio || 1, 2);
    const width = Math.round(scene.width * ratio);
    const height = Math.round(scene.height * ratio);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    glow.width = Math.max(1, Math.ceil(scene.width / GLOW_SCALE));
    glow.height = Math.max(1, Math.ceil(scene.height / GLOW_SCALE));
  }

  function startingPoint(node: SwarmNode, motion: SwarmMotion, previous: ReadonlyMap<string, SwarmNode>): Pick<Dot, "fromX" | "fromY" | "fromR"> {
    if (motion === "still") return { fromX: node.x, fromY: node.y, fromR: node.r };
    if (motion === "intro") {
      return { fromX: axis.centerX, fromY: centerY + (node.y - centerY) * INTRO_FLATTEN, fromR: node.r };
    }
    const before = previous.get(node.stock.code);
    return before === undefined
      ? { fromX: node.x, fromY: node.y, fromR: 0 }
      : { fromX: before.x, fromY: before.y, fromR: before.r };
  }

  return {
    show(next, requested) {
      const resizedDuringIntro = requested === "still" && running === "intro" && duration > 0;
      const motion = resizedDuringIntro ? "intro" : requested;
      const previous = new Map(drawn.map((node) => [node.stock.code, node]));
      scene = next;
      resize();
      axisY = scene.height - AXIS_ROOM_PX;
      axis = swarmAxis(scene.stocks.map((stock) => stock.rate), scene.width);
      const floor = axisY - AXIS_GAP_PX;
      centerY = (scene.top + floor) / 2;
      const nodes = layoutSwarm(scene.stocks, {
        axis,
        width: scene.width,
        room: (floor - scene.top) / 2,
      });
      dots = nodes.map((node, index) => {
        const placed = { ...node, y: centerY + node.y };
        return { ...placed, ...startingPoint(placed, motion, previous), delay: motion === "intro" ? introDelay(node.stock, index) : 0 };
      });
      running = motion;
      duration = motion === "still" ? 0 : motion === "intro" ? INTRO_MS : SETTLE_MS;
      if (!resizedDuringIntro) startedAt = performance.now();
      if (duration > 0) onSettled(false);
      schedule();
    },
    repaint() {
      palette = readPalette();
      glowStrength = readGlow();
      font = getComputedStyle(canvas).fontFamily;
      schedule();
    },
    nodeAt: (x, y) => (duration > 0 && running === "intro" ? null : nearestNode(duration > 0 ? dots : drawn, x, y, HOVER_SLACK_PX)),
    restingNode: (code) => dots.find((dot) => dot.stock.code === code) ?? null,
    focus(code) {
      if (focused === code) return;
      focused = code;
      schedule();
    },
    destroy() {
      if (frame !== 0) cancelAnimationFrame(frame);
    },
  };
}
