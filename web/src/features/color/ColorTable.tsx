import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { colorName, isHexColor, sameColor, type HexColor } from "../../lib/colors";
import { adaptHexForBackground } from "../../lib/colorContrast";
import { readChartBackgroundHex } from "../../chart/theme";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme } from "../../persist/theme";
import { beginSettingsTransaction, flushSettledSettingsTransactions, type SettingsTransaction } from "../../chart/settingsHistory";
import { ColorGrid, Swatch } from "./ColorGrid";
import { ChevronIcon } from "../../ui/icons";
import { type ColorMore } from "./colorMore";
import { ColorDialog, rememberColor, resolvedColor, useRecentColors } from "./ColorPicker";

export interface ThemeSwatch<T extends string> { name: string; value: T; css: string; dashed?: boolean }

export function ColorTable<T extends string = never>({ label, value, theme = [], width = 1, more, adaptContrast = false, onChange }: {
  label: string;
  value: HexColor | T;
  theme?: readonly ThemeSwatch<T>[];
  width?: number;
  more?: ColorMore;
  adaptContrast?: boolean;
  onChange(color: HexColor | T): void;
}) {
  const recent = useRecentColors();
  const [custom, setCustom] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<(() => void) | null>(null);
  const snapshotRef = useRef<HexColor | T>(value);
  const txRef = useRef<SettingsTransaction | null>(null);
  const endModeRef = useRef<"commit" | "cancel" | null>(null);
  const themeKey = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);
  const themed = theme.find((swatch) => swatch.value === value);
  const hex = isHexColor(value) ? value : resolvedColor(themed?.css ?? "");
  const chartBg = adaptContrast && !themed && themeKey ? readChartBackgroundHex() : "";
  const shownHex = chartBg ? adaptHexForBackground(hex, chartBg) : hex;
  const adapted = adaptContrast && !themed && !sameColor(shownHex, hex);
  const chooseHex = (color: HexColor) => { rememberColor(color); onChange(color); };
  const folded = more !== undefined && !more.open;

  const settleTransaction = (flushNow: boolean) => {
    const tx = txRef.current;
    if (tx === null) return;
    txRef.current = null;
    const mode = endModeRef.current ?? "commit";
    endModeRef.current = null;
    tx.settle(mode);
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
    <div className="color-table-head"><span>{label}</span><span><i style={{ background: themed?.css ?? shownHex }} />{themed?.name ?? colorName(hex)}</span></div>
    {adapted && <div className="color-table-adapt"><i style={{ background: shownHex }} /><span>테마 대비 자동 보정 표시 ({shownHex})</span></div>}
    {theme.length > 0 && <>
      <div role="group" aria-label="테마 색" className="color-table-row">
        <span aria-hidden="true">테마</span>
        <div className="color-table-swatches">
          {theme.map((swatch) => <Swatch key={swatch.value} name={swatch.name} css={swatch.css} hex={resolvedColor(swatch.css)} dashed={swatch.dashed} pressed={swatch.value === value} onClick={() => onChange(swatch.value)} />)}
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
      {recent.length
        ? <div className="color-table-cells">{recent.map((color) => <Swatch key={color} name="최근 색상" css={color} hex={color} pressed={!themed && sameColor(hex, color)} onClick={() => chooseHex(color)} />)}</div>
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
        width={width}
        trigger={trigger}
        confirmRef={confirmRef}
        startCustom
        onChange={onChange}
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
