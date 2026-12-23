export interface RibbonLabelSpot {
  readonly x: number;
  readonly y: number;
  readonly anchor: "start" | "middle" | "end";
}

export interface RibbonLabelRequest {
  readonly id: string;
  readonly text: string;
  readonly fontSize: number;
  readonly dotX: number;
  readonly dotY: number;
  readonly preferBelow: boolean;
  readonly priority: number;
}

export interface LabelBox {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
}

const DOT_REACH = 7;
const HALO = 2;
const WIDE_EM = 0.95;
const NARROW_EM = 0.62;

export function ribbonLabelBox(text: string, fontSize: number, spot: RibbonLabelSpot): LabelBox {
  let ems = 0;
  for (const char of text) ems += char.charCodeAt(0) > 0x2e80 ? WIDE_EM : NARROW_EM;
  const width = ems * fontSize;
  const x0 = spot.anchor === "start" ? spot.x : spot.anchor === "end" ? spot.x - width : spot.x - width / 2;
  return { x0: x0 - HALO, x1: x0 + width + HALO, y0: spot.y - fontSize - HALO, y1: spot.y + fontSize * 0.25 + HALO };
}

export const boxesOverlap = (a: LabelBox, b: LabelBox): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

function spotsAround({ dotX, dotY, preferBelow }: RibbonLabelRequest): RibbonLabelSpot[] {
  const sides = (dy: number): RibbonLabelSpot[] => [
    { x: dotX + 9, y: dotY + dy, anchor: "start" },
    { x: dotX - 9, y: dotY + dy, anchor: "end" },
    { x: dotX, y: dotY + (dy < 0 ? dy - 3 : dy + 5), anchor: "middle" },
  ];
  const near = preferBelow ? [17, -9] : [-9, 17];
  const far = preferBelow ? [33, -25, 49, -41] : [-25, 33, -41, 49];
  return [...near, ...far].flatMap(sides);
}

export function placeRibbonLabels(
  requests: readonly RibbonLabelRequest[],
  bounds: LabelBox,
): ReadonlyMap<string, RibbonLabelSpot> {
  const taken: LabelBox[] = requests.map(({ dotX, dotY }) => ({
    x0: dotX - DOT_REACH,
    x1: dotX + DOT_REACH,
    y0: dotY - DOT_REACH,
    y1: dotY + DOT_REACH,
  }));
  const placed = new Map<string, RibbonLabelSpot>();
  for (const request of [...requests].sort((a, b) => b.priority - a.priority)) {
    for (const spot of spotsAround(request)) {
      const box = ribbonLabelBox(request.text, request.fontSize, spot);
      const inside = box.x0 >= bounds.x0 && box.x1 <= bounds.x1 && box.y0 >= bounds.y0 && box.y1 <= bounds.y1;
      if (!inside || taken.some((other) => boxesOverlap(box, other))) continue;
      taken.push(box);
      placed.set(request.id, spot);
      break;
    }
  }
  return placed;
}
