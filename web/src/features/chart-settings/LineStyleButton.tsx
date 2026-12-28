import type { DayLevelColor, DayLevelDash } from "../../chart/dayLevels";
import type { LineWidth } from "../../chart/settings";
import { isPaletteColorToken, paletteCssVar } from "../../lib/colors";
import { PopToggle } from "../overlay/PopoverFrame";
import { ColorTable } from "../color/ColorTable";
import { DropBud, DropChoice, DropRow } from "../overlay/SettingsDrop";
import type { SegmentedOption } from "../ui/Segmented";

export interface LineStyle {
  readonly color: DayLevelColor;
  readonly width: LineWidth;
  readonly dash: DayLevelDash;
}

type WidthChoice = `${LineWidth}`;

const WIDTHS = [1, 2, 3, 4, 5] as const satisfies readonly LineWidth[];
const WIDTH_OPTIONS = WIDTHS.map((width): SegmentedOption<WidthChoice> => ({ value: `${width}`, label: String(width), ariaLabel: `${width}px` }));
const DASH_OPTIONS = [
  { value: "solid", label: "실선" },
  { value: "dashed", label: "파선" },
  { value: "dotted", label: "점선" },
] as const satisfies readonly SegmentedOption<DayLevelDash>[];
const DASH_PATTERN: Record<DayLevelDash, string | undefined> = { solid: undefined, dashed: "5 3", dotted: "1.5 2.5" };

export const lineCssColor = (color: DayLevelColor): string => (isPaletteColorToken(color) ? paletteCssVar(color) : color);

export function LineStyleButton({ label, line, onPeek, onChange }: {
  readonly label: string;
  readonly line: LineStyle;
  readonly onPeek: (patch: Partial<LineStyle> | null) => void;
  readonly onChange: (patch: Partial<LineStyle>) => void;
}) {
  const { color, width, dash } = line;
  return (
    <DropBud
      name={`${label} 색·굵기·모양`}
      trigger={(
        <svg viewBox="0 0 20 10" width="20" height="10" aria-hidden="true">
          <line x1="0" y1="5" x2="20" y2="5" stroke={lineCssColor(color)} strokeWidth={width} strokeDasharray={DASH_PATTERN[dash]} />
        </svg>
      )}
    >
      <ColorTable label={`${label} 색`} value={color} width={width} onPeek={(next) => onPeek(next && { color: next })} onChange={(next) => onChange({ color: next })} />
      <DropRow label="굵기">
        <DropChoice<WidthChoice>
          label={`${label} 굵기`}
          options={WIDTH_OPTIONS}
          value={`${width}`}
          onPeek={(next) => onPeek(next && { width: Number(next) as LineWidth })}
          onChange={(next) => onChange({ width: Number(next) as LineWidth })}
        />
      </DropRow>
      <DropRow label="모양">
        <DropChoice<DayLevelDash> label={`${label} 모양`} options={DASH_OPTIONS} value={dash} onPeek={(next) => onPeek(next && { dash: next })} onChange={(next) => onChange({ dash: next })} />
      </DropRow>
    </DropBud>
  );
}

export function LinePill({ label, name, switchName, title, line, onPeek, onChange }: {
  readonly label: string;
  readonly name: string;
  readonly switchName: string;
  readonly title?: string;
  readonly line: LineStyle & { readonly on: boolean };
  readonly onPeek: (patch: Partial<LineStyle & { on: boolean }> | null) => void;
  readonly onChange: (patch: Partial<LineStyle & { on: boolean }>) => void;
}) {
  return (
    <span className="drop-pill" data-on={line.on ? "" : undefined}>
      <PopToggle label={label} ariaLabel={switchName} title={title} checked={line.on} onPeek={(on) => onPeek(on === null ? null : { on })} onChange={(on) => onChange({ on })} />
      {line.on && <LineStyleButton label={name} line={line} onPeek={onPeek} onChange={onChange} />}
    </span>
  );
}
