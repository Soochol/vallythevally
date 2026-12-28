import { PALETTE_TABLE, type HexColor, type PaletteColorToken } from "../../lib/colors";
import { useThemeMode } from "../../persist/useThemeMode";
import { resolvedPaletteHex } from "./resolveColor";

export function Swatch({ name, css, hex, dashed, pressed, onPeek, onClick }: { name: string; css: string; hex: HexColor; dashed?: boolean; pressed: boolean; onPeek?: (over: boolean) => void; onClick(): void }) {
  return <button type="button" className="color-cell" style={{ backgroundColor: css }} data-dashed={dashed ? "" : undefined} aria-label={`${name} ${hex}`} aria-pressed={pressed} onPointerEnter={onPeek && ((event) => { if (event.pointerType !== "touch") onPeek(true); })} onPointerLeave={onPeek && (() => onPeek(false))} onClick={onClick} />;
}

export function ColorGrid({ label, selected, onPeek, onChoose }: { label: string; selected: PaletteColorToken | null; onPeek?: (token: PaletteColorToken | null) => void; onChoose(token: PaletteColorToken): void }) {
  const mode = useThemeMode();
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
            onPeek={onPeek && ((over) => onPeek(over ? swatch.token : null))}
            onClick={() => onChoose(swatch.token)}
          />
        ))}
      </div>
    </div>)}
  </div>;
}
