import { shapeSetOf, trackedValuesOf, valueShape } from "./legendShapes";

export type LegendTier = "compact" | "minimal";

export interface LegendTierInput {
  readonly chartWidth: number;
  readonly paneHeight: number;
  readonly phone: boolean;
}

export const MINIMAL_BELOW_WIDTH = 320;
export const LEGEND_LEFT = 12;

export function legendTier({ chartWidth, phone }: LegendTierInput): LegendTier {
  if (phone || chartWidth < MINIMAL_BELOW_WIDTH) return "minimal";
  return "compact";
}

export function denserTier(tier: LegendTier): LegendTier | null {
  return tier === "compact" ? "minimal" : null;
}

export function indicatorRowsFoldable(rowCount: number): boolean {
  return rowCount > 0;
}

export function indicatorRowsFolded(tier: LegendTier, rowCount: number, pinnedOpen: boolean): boolean {
  if (!indicatorRowsFoldable(rowCount)) return false;
  if (tier === "minimal") return true;
  return !pinnedOpen;
}

export interface LegendField {
  element: HTMLElement;
  alternatives: readonly string[];
  overlay?: string | undefined;
}

export interface LegendProjection {
  root: HTMLElement;
  fields: readonly LegendField[];
}

const PROBE_DIGITS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

function expandShapeDigits(shapes: Iterable<string>): string {
  const lines: string[] = [];
  for (const shape of shapes) {
    if (!shape.includes("0")) {
      lines.push(shape);
      continue;
    }
    for (const digit of PROBE_DIGITS) lines.push(shape.replaceAll("0", digit));
  }
  return lines.join("\n");
}

function probeShapes({ alternatives, overlay }: LegendField): string {
  const tracked = trackedValuesOf(alternatives);
  const shapes = tracked ? tracked.uniqueShapes() : shapeSetOf(alternatives);
  return expandShapeDigits(overlay === undefined ? shapes : [...shapes, valueShape(overlay)]);
}

export function reserveLegendFields(fields: readonly LegendField[]): void {
  const measured = fields.map(({ element }) => {
    const style = getComputedStyle(element);
    return {
      text: { font: style.font, letterSpacing: style.letterSpacing, fontFeatureSettings: style.fontFeatureSettings, fontVariantNumeric: style.fontVariantNumeric },
      chrome: [style.paddingLeft, style.paddingRight, style.borderLeftWidth, style.borderRightWidth].reduce((sum, value) => sum + parseFloat(value), 0),
    };
  });
  const probes = fields.map((field, i) => {
    const probe = document.createElement("span");
    probe.textContent = probeShapes(field);
    Object.assign(probe.style, measured[i]!.text, { position: "absolute", whiteSpace: "pre", width: "max-content", maxWidth: "none", height: "0px", overflow: "hidden" });
    field.element.append(probe);
    return probe;
  });
  const widths = probes.map((probe) => probe.getBoundingClientRect().width);
  fields.forEach(({ element, alternatives }, i) => {
    const { chrome } = measured[i]!;
    element.textContent = alternatives[0] ?? "";
    element.hidden = alternatives.length === 0;
    Object.assign(element.style, { display: alternatives.length ? "inline-block" : "none", width: `${(widths[i] ?? 0) + chrome}px`, flexShrink: "0" });
  });
}
