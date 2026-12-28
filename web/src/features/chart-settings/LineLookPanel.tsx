import type { ReactNode } from "react";
import type { DayLevelDash } from "../../chart/dayLevels";
import type { LineWidth } from "../../chart/settings";
import { isHexColor, isPaletteColorToken, PALETTE_TABLE, sameColor, type HexColor, type PaletteColorToken } from "../../lib/colors";
import { useThemeMode } from "../../persist/useThemeMode";
import { Swatch } from "../color/ColorGrid";
import { CustomColorButton } from "../color/CustomColorButton";
import type { QuickColor } from "../color/quickColors";
import { resolveColorHex, resolvedPaletteHex } from "../color/resolveColor";
import { DropChoice } from "../overlay/SettingsDrop";
import type { SegmentedOption } from "../ui/Segmented";
import { DASH_PATTERN, LineSample } from "./LineSample";

export type LineColor<C extends string> = HexColor | PaletteColorToken | C;

export interface LineLookPatch<C extends string> {
  readonly color?: LineColor<C>;
  readonly width?: LineWidth;
  readonly dash?: DayLevelDash;
  readonly opacity?: number;
}

type WidthChoice = `${LineWidth}`;

export const LINE_WIDTHS = [1, 2, 3, 4, 5] as const satisfies readonly LineWidth[];
const DASH_NAMES = { solid: "실선", dashed: "파선", dotted: "점선" } as const satisfies Record<DayLevelDash, string>;
const DASHES = ["solid", "dashed", "dotted"] as const satisfies readonly (keyof typeof DASH_PATTERN)[];
const DASH_OPTIONS = DASHES.map((dash): SegmentedOption<DayLevelDash> => ({ value: dash, ariaLabel: DASH_NAMES[dash], title: DASH_NAMES[dash], label: <LineSample dash={dash} size={42} /> }));
const OPACITY_MIN_PERCENT = 10;

const widthOption = (width: LineWidth): SegmentedOption<WidthChoice> => ({ value: `${width}`, ariaLabel: `${width}px`, title: `${width}px`, label: <LineSample width={width} /> });

export function LineLookPanel<C extends string = never>({ label, title = label, color, css, width, widths = LINE_WIDTHS, dash, opacity, quick = [], aside, foot, children, capture, onPeek, onChange }: {
  readonly label: string;
  readonly title?: string;
  readonly color: LineColor<C> | null;
  readonly css: string;
  readonly width?: LineWidth;
  readonly widths?: readonly LineWidth[];
  readonly dash?: DayLevelDash;
  readonly opacity?: number;
  readonly quick?: readonly QuickColor<LineColor<C>>[];
  readonly aside?: ReactNode;
  readonly foot?: ReactNode;
  readonly children?: ReactNode;
  readonly capture?: () => () => void;
  readonly onPeek?: (patch: LineLookPatch<C> | null) => void;
  readonly onChange: (patch: LineLookPatch<C>) => void;
}) {
  const mode = useThemeMode();
  const paletteToken = isPaletteColorToken(color) ? color : null;
  const listed = paletteToken !== null || quick.some((one) => one.value === color);
  const adapted = isHexColor(color) && isHexColor(css) && !sameColor(color, css) ? css : null;
  const percent = opacity === undefined ? 0 : Math.round(opacity * 100);
  return (
    <div className="line-look">
      <div className="line-look-head">
        <b>{title}</b>
        {color !== null && (
          <CustomColorButton
            label={`${label} 색`}
            value={color}
            hex={resolveColorHex(isHexColor(color) || paletteToken !== null ? color : css, mode)}
            paletteToken={paletteToken}
            width={width ?? 1}
            swatch={listed ? null : css}
            capture={capture}
            onChange={(next) => onChange({ color: next })}
          />
        )}
        {aside}
      </div>
      {children}
      {color !== null && quick.length > 0 && (
        <div role="group" aria-label={`${label} 바로 고르기`} className="line-look-quick" onPointerLeave={onPeek && (() => onPeek(null))}>
          {quick.map(({ name, value, css: quickCss }) => (
            <button
              key={value}
              type="button"
              aria-pressed={value === color}
              onPointerEnter={onPeek && ((event) => { if (event.pointerType !== "touch") onPeek({ color: value }); })}
              onClick={() => onChange({ color: value })}
            >
              <i aria-hidden="true" style={{ background: quickCss }} />
              {name}
            </button>
          ))}
        </div>
      )}
      {color !== null && (
        <div role="group" aria-label={`${label} 색`} className="line-look-colors">
          {PALETTE_TABLE.flatMap((row) => row.swatches.map(({ token, name, css: swatchCss }) => (
            <Swatch key={token} name={name} css={swatchCss} hex={resolvedPaletteHex(token, mode)} pressed={token === color} onPeek={onPeek && ((over) => onPeek(over ? { color: token } : null))} onClick={() => onChange({ color: token })} />
          )))}
        </div>
      )}
      {adapted && <p className="drop-note">테마 대비 자동 보정 표시 ({adapted})</p>}
      {width !== undefined && (
        <LinePart name="굵기">
          <DropChoice<WidthChoice>
            label={`${label} 굵기`}
            options={widths.map(widthOption)}
            value={`${width}`}
            onPeek={onPeek && ((next) => onPeek(next && { width: Number(next) as LineWidth }))}
            onChange={(next) => onChange({ width: Number(next) as LineWidth })}
          />
        </LinePart>
      )}
      {dash !== undefined && (
        <LinePart name="모양">
          <DropChoice<DayLevelDash> label={`${label} 모양`} options={DASH_OPTIONS} value={dash} onPeek={onPeek && ((next) => onPeek(next && { dash: next }))} onChange={(next) => onChange({ dash: next })} />
        </LinePart>
      )}
      {opacity !== undefined && (
        <label className="line-look-opacity">
          <span>불투명도</span>
          <input type="range" aria-label={`${label} 불투명도`} min={OPACITY_MIN_PERCENT} max={100} step={1} value={percent} onChange={(event) => onChange({ opacity: Number(event.target.value) / 100 })} />
          <output>{percent}%</output>
        </label>
      )}
      {foot && <div className="line-look-foot">{foot}</div>}
    </div>
  );
}

export function LinePart({ name, children }: { readonly name: string; readonly children: ReactNode }) {
  return (
    <div>
      <span className="line-look-label" aria-hidden="true">{name}</span>
      {children}
    </div>
  );
}
