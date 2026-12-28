import type { DayLevelColor, DayLevelDash } from "../../chart/dayLevels";
import type { LineWidth } from "../../chart/settings";
import { isPaletteColorToken, paletteCssVar } from "../../lib/colors";
import type { QuickColor } from "../color/quickColors";
import { PopToggle } from "../overlay/PopoverFrame";
import { DropBud } from "../overlay/SettingsDrop";
import { LineLookPanel, type LineColor, type LineLookPatch } from "./LineLookPanel";
import { LineSample } from "./LineSample";

export interface LineStyle {
  readonly color: DayLevelColor;
  readonly width: LineWidth;
  readonly dash: DayLevelDash;
}

export const lineCssColor = (color: DayLevelColor): string => (isPaletteColorToken(color) ? paletteCssVar(color) : color);

export const lineLookName = (label: string, { color, width, dash }: { readonly color?: unknown; readonly width?: unknown; readonly dash?: unknown }): string =>
  `${label} ${[color == null ? null : "색", width === undefined ? null : "굵기", dash === undefined ? null : "모양"].filter((part) => part !== null).join("·")}`;

export function LineStyleButton<C extends string = never>({ label, line, css, widths, quick, onPeek, onChange }: {
  readonly label: string;
  readonly line: { readonly color: LineColor<C> | null; readonly width?: LineWidth; readonly dash?: DayLevelDash };
  readonly css: string;
  readonly widths?: readonly LineWidth[];
  readonly quick?: readonly QuickColor<LineColor<C>>[];
  readonly onPeek?: (patch: LineLookPatch<C> | null) => void;
  readonly onChange: (patch: LineLookPatch<C>) => void;
}) {
  const { color, width, dash } = line;
  const colorOnly = width === undefined && dash === undefined;
  return (
    <DropBud name={lineLookName(label, line)} trigger={colorOnly ? <i className="line-look-dot" style={{ background: css }} /> : <LineSample css={css} width={width} dash={dash} size={20} />}>
      <LineLookPanel<C> label={label} color={color} css={css} width={width} widths={widths} dash={dash} quick={quick} onPeek={onPeek} onChange={onChange} />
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
      {line.on && <LineStyleButton label={name} line={line} css={lineCssColor(line.color)} onPeek={onPeek} onChange={onChange} />}
    </span>
  );
}
