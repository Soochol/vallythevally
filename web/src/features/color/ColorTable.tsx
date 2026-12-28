import { useEffect, useRef, useState } from "react";
import { colorName, isHexColor, isPaletteColorToken, paletteCssVar, paletteTokenName, sameColor, type HexColor, type PaletteColorToken } from "../../lib/colors";
import { adaptHexForBackground } from "../../lib/colorContrast";
import { readChartBackgroundHex } from "../../chart/theme";
import { useThemeMode } from "../../persist/useThemeMode";
import { beginSettingsTransaction, flushSettledSettingsTransactions, type SettingsTransaction } from "../../chart/settingsHistory";
import { ColorGrid, Swatch } from "./ColorGrid";
import { ChevronIcon } from "../../ui/icons";
import { type ColorMore } from "./colorMore";
import { ColorDialog, rememberColor, useRecentColors } from "./ColorPicker";
import { resolveColorHex } from "./resolveColor";

export interface ThemeSwatch<T extends string> { name: string; value: T; css: string; dashed?: boolean }

export function ColorTable<T extends string = PaletteColorToken>({ label, value, theme = [], legacyTheme = [], width = 1, more, startFolded = false, adaptContrast = false, onPeek, onChange }: {
  label: string;
  value: HexColor | PaletteColorToken | T;
  theme?: readonly ThemeSwatch<T>[];
  legacyTheme?: readonly ThemeSwatch<T>[];
  width?: number;
  more?: ColorMore;
  startFolded?: boolean;
  adaptContrast?: boolean;
  onPeek?: (color: HexColor | PaletteColorToken | T | null) => void;
  onChange(color: HexColor | PaletteColorToken | T): void;
}) {
  const peekAt = (color: HexColor | PaletteColorToken | T) => onPeek && ((over: boolean) => onPeek(over ? color : null));
  const recent = useRecentColors();
  const [custom, setCustom] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<(() => void) | null>(null);
  const snapshotRef = useRef<HexColor | PaletteColorToken | T>(value);
  const txRef = useRef<SettingsTransaction | null>(null);
  const endModeRef = useRef<"commit" | "cancel" | null>(null);
  const mode = useThemeMode();
  const paletteToken = isPaletteColorToken(value) ? value : null;
  const themed = paletteToken ? undefined : (theme.find((swatch) => swatch.value === value) ?? legacyTheme.find((swatch) => swatch.value === value));
  const isCustomHex = paletteToken === null && themed === undefined && isHexColor(value);
  const hex = themed ? resolveColorHex(themed.css, mode) : resolveColorHex(value, mode);
  const chartBg = adaptContrast && isCustomHex && mode ? readChartBackgroundHex() : "";
  const shownHex = chartBg ? adaptHexForBackground(hex, chartBg) : hex;
  const adapted = adaptContrast && isCustomHex && !sameColor(shownHex, hex);
  const headCss = paletteToken ? paletteCssVar(paletteToken) : themed ? themed.css : shownHex;
  const headName = paletteToken ? paletteTokenName(paletteToken) : themed ? themed.name : colorName(hex);
  const chooseHex = (color: HexColor) => { rememberColor(color); onChange(color); };
  const [tableShown, setTableShown] = useState(!startFolded);
  const folded = !tableShown || (more !== undefined && !more.open);
  const current = <span><i style={{ background: headCss }} />{headName}{startFolded && <ChevronIcon />}</span>;

  const settleTransaction = (flushNow: boolean) => {
    const tx = txRef.current;
    if (tx === null) return;
    txRef.current = null;
    const txMode = endModeRef.current ?? "commit";
    endModeRef.current = null;
    tx.settle(txMode);
    if (flushNow) tx.flush();
  };

  useEffect(() => {
    if (!custom || folded) settleTransaction(false);
  }, [custom, folded]);

  useEffect(() => () => settleTransaction(true), []);

  const toggleCustom = () => {
    if (custom) {
      confirmRef.current?.();
      return;
    }
    flushSettledSettingsTransactions();
    snapshotRef.current = value;
    endModeRef.current = null;
    txRef.current = beginSettingsTransaction();
    setCustom(true);
  };
  return <div role="group" aria-label={label} className="color-table">
    {startFolded
      ? <button type="button" className="color-table-head" aria-expanded={tableShown} onClick={() => setTableShown(!tableShown)}><span>{label}</span>{current}</button>
      : <div className="color-table-head"><span>{label}</span>{current}</div>}
    {adapted && <div className="color-table-adapt"><i style={{ background: shownHex }} /><span>테마 대비 자동 보정 표시 ({shownHex})</span></div>}
    {tableShown && <>
    <ColorGrid label="색상표" selected={paletteToken} onPeek={onPeek} onChoose={(token) => onChange(token)} />
    {theme.length > 0 && (
      <div role="group" aria-label="테마 색" className="color-table-row">
        <span aria-hidden="true">{theme.every((s) => s.dashed) ? "점선" : "테마"}</span>
        <div className="color-table-swatches">
          {theme.map((swatch) => (
            <Swatch
              key={swatch.value}
              name={swatch.name}
              css={swatch.css}
              hex={resolveColorHex(swatch.css, mode)}
              dashed={swatch.dashed}
              pressed={swatch.value === value}
              onPeek={peekAt(swatch.value)}
              onClick={() => onChange(swatch.value)}
            />
          ))}
        </div>
      </div>
    )}
    {more && <button type="button" className="color-more" aria-expanded={more.open} onClick={more.toggle}>{more.open ? "색 줄이기" : "색 더 보기"}<span aria-hidden="true" data-open={more.open}><ChevronIcon /></span></button>}
    </>}
    {!folded && <>
    <hr />
    <div role="group" aria-label="최근 쓴 색상" className="color-table-row">
      <span aria-hidden="true">최근</span>
      {recent.length
        ? <div className="color-table-cells">{recent.map((color) => <Swatch key={color} name="최근 색상" css={color} hex={color} pressed={isCustomHex && sameColor(hex, color)} onPeek={peekAt(color)} onClick={() => chooseHex(color)} />)}</div>
        : <p>고른 색이 여기에 모입니다</p>}
    </div>
    <div className="color-table-foot">
      <span className="ui-field"><span>HEX</span>{hex}</span>
      <button ref={trigger} type="button" className="btn btn-sm" aria-haspopup="dialog" aria-expanded={custom} onClick={toggleCustom}>직접 고르기</button>
    </div>
    </>}
    {custom && !folded && (
      <ColorDialog
        label={label}
        initial={hex}
        selectedToken={paletteToken}
        width={width}
        trigger={trigger}
        confirmRef={confirmRef}
        startCustom
        onChoosePalette={(token) => onChange(token)}
        onChange={(nextHex) => onChange(nextHex)}
        onConfirm={() => { endModeRef.current = "commit"; }}
        onRevert={() => {
          endModeRef.current = "cancel";
          onChange(snapshotRef.current);
        }}
        onClose={() => setCustom(false)}
      />
    )}
  </div>;
}
