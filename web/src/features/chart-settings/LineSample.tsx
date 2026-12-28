import type { DayLevelDash } from "../../chart/dayLevels";

export const DASH_PATTERN: Record<DayLevelDash, string | undefined> = { solid: undefined, dashed: "5 3", dotted: "1.5 2.5" };

export function LineSample({ css = "currentColor", width = 2, dash = "solid", opacity, size = 28 }: { readonly css?: string; readonly width?: number; readonly dash?: DayLevelDash; readonly opacity?: number; readonly size?: number }) {
  return (
    <svg viewBox={`0 0 ${size} 10`} width={size} height="10" aria-hidden="true" className="flex-none">
      <line x1="0" y1="5" x2={size} y2="5" stroke={css} strokeOpacity={opacity} strokeWidth={width} strokeDasharray={DASH_PATTERN[dash]} />
    </svg>
  );
}
