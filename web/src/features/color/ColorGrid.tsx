import { useSyncExternalStore } from "react";
import { normalizeHex, PALETTE_TABLE, paletteHex, type HexColor, type PaletteColorToken } from "../../lib/colors";
import { appliedThemeKey, DEFAULT_THEME_KEY, subscribeTheme, themeFromKey, type ThemeMode } from "../../persist/theme";

export function resolvedPaletteHex(token: PaletteColorToken, mode: ThemeMode): HexColor {
  if (typeof document !== "undefined") {
    const computed = normalizeHex(getComputedStyle(document.documentElement).getPropertyValue(`--${token}`));
    if (computed) return computed;
  }
  return paletteHex(token, mode);
}

export function Swatch({ name, css, hex, dashed, pressed, onClick }: { name: string; css: string; hex: HexColor; dashed?: boolean; pressed: boolean; onClick(): void }) {
  return <button type="button" className="color-cell" style={{ backgroundColor: css }} data-dashed={dashed ? "" : undefined} aria-label={`${name} ${hex}`} aria-pressed={pressed} onClick={onClick} />;
}

export function ColorGrid({ label, selected, onChoose }: { label: string; selected: PaletteColorToken | null; onChoose(token: PaletteColorToken): void }) {
  const themeKey = useSyncExternalStore(subscribeTheme, () => appliedThemeKey(), () => DEFAULT_THEME_KEY);
  const mode = themeFromKey(themeKey).mode;
  return <div role="group" aria-label={label} className="color-table-rows">
    {PALETTE_TABLE.map((row) => <div key={row.label} className="color-table-row" role="group" aria-label={row.label}>
      <span aria-hidden="true">{row.label}</span>
      <div className="color-table-cells">
        {row.swatches.map((swatch) => (
          <Swatch
            key={swatch.token}
            name={swatch.name}
            css={swatch.css}
            hex={resolvedPaletteHex(swatch.token, mode)}
            pressed={selected === swatch.token}
            onClick={() => onChoose(swatch.token)}
          />
        ))}
      </div>
    </div>)}
  </div>;
}
