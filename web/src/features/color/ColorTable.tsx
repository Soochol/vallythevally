import { useRef, useState, useSyncExternalStore } from "react";
import { colorName, isHexColor, sameColor, type HexColor } from "../../lib/colors";
import { adaptHexForBackground } from "../../lib/colorContrast";
import { readChartBackgroundHex } from "../../chart/theme";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme } from "../../persist/theme";
import { ColorGrid, Swatch } from "./ColorGrid";
import { ChevronIcon } from "../icons";
import { type ColorMore } from "./colorMore";
import { ColorDialog, readRecent, rememberColor, resolvedColor } from "./ColorPicker";

export interface ThemeSwatch<T extends string> { name: string; value: T; css: string }

export function ColorTable<T extends string = never>({ label, value, theme = [], width = 1, more, adaptContrast = false, onChange }: {
  label: string;
  value: HexColor | T;
  theme?: readonly ThemeSwatch<T>[];
  width?: number;
  more?: ColorMore;
  adaptContrast?: boolean;
  onChange(color: HexColor | T): void;
}) {
  const [recent] = useState(readRecent);
  const [custom, setCustom] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const themeKey = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);
  const themed = theme.find((swatch) => swatch.value === value);
  const hex = isHexColor(value) ? value : resolvedColor(themed?.css ?? "");
  const chartBg = adaptContrast && !themed && themeKey ? readChartBackgroundHex() : "";
  const shownHex = chartBg ? adaptHexForBackground(hex, chartBg) : hex;
  const adapted = adaptContrast && !themed && !sameColor(shownHex, hex);
  const chooseHex = (color: HexColor) => { rememberColor(color); onChange(color); };
  const folded = more !== undefined && !more.open;
  return <div role="group" aria-label={label} className="color-table">
    <div className="color-table-head"><span>{label}</span><span><i style={{ background: themed?.css ?? shownHex }} />{themed?.name ?? colorName(hex)}</span></div>
    {adapted && <div className="color-table-adapt"><i style={{ background: shownHex }} /><span>테마 대비 자동 보정 표시 ({shownHex})</span></div>}
    {theme.length > 0 && <>
      <div role="group" aria-label="테마 색" className="color-table-row" data-theme-row="">
        <span aria-hidden="true">테마</span>
        <div className="color-table-swatches">
          {theme.map((swatch) => <Swatch key={swatch.value} name={swatch.name} css={swatch.css} hex={resolvedColor(swatch.css)} pressed={swatch.value === value} onClick={() => onChange(swatch.value)} />)}
        </div>
      </div>
    </>}
    {more && <button type="button" className="color-more" aria-expanded={more.open} onClick={more.toggle}>{more.open ? "색 줄이기" : "색 더 보기"}<span aria-hidden="true" data-open={more.open}><ChevronIcon /></span></button>}
    {!folded && <>
    <hr />
    <ColorGrid label="색상표" selected={themed ? "" : hex} onChoose={chooseHex} />
    <hr />
    <div role="group" aria-label="최근 쓴 색상" className="color-table-row">
      <span aria-hidden="true">최근</span>
      {recent.length ? recent.map((color) => <Swatch key={color} name="최근 색상" css={color} hex={color} pressed={!themed && sameColor(hex, color)} onClick={() => chooseHex(color)} />) : <p>고른 색이 여기에 모입니다</p>}
    </div>
    <div className="color-table-foot">
      <span className="ui-field"><span>HEX</span>{hex}</span>
      <button ref={trigger} type="button" className="btn btn-sm" aria-haspopup="dialog" aria-expanded={custom} onClick={() => setCustom((open) => !open)}>직접 고르기</button>
    </div>
    </>}
    {custom && !folded && (
      <ColorDialog
        label={label}
        initial={hex}
        initialRaw={value}
        width={width}
        trigger={trigger}
        startCustom
        onChange={onChange}
        onRevert={(raw) => {
          if (isHexColor(raw)) onChange(raw);
          else {
            const match = theme.find((swatch) => swatch.value === raw);
            if (match) onChange(match.value);
          }
        }}
        onClose={() => setCustom(false)}
      />
    )}
  </div>;
}
