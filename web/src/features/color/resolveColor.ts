import {
  FALLBACK_PICKED_COLOR,
  fromDrawingPaletteToken,
  isPaletteColorToken,
  normalizeHex,
  paletteHex,
  type HexColor,
  type PaletteColorToken,
} from "../../lib/colors";
import type { ThemeMode } from "../../persist/theme";

function readCssHex(variable: string): HexColor | null {
  if (typeof document === "undefined") return null;
  return normalizeHex(getComputedStyle(document.documentElement).getPropertyValue(variable));
}

export function resolvedPaletteHex(token: PaletteColorToken, mode: ThemeMode): HexColor {
  return readCssHex(`--${token}`) ?? paletteHex(token, mode);
}

export function resolveColorHex(value: string, mode: ThemeMode): HexColor {
  const direct = normalizeHex(value);
  if (direct) return direct;
  const paletteToken = isPaletteColorToken(value)
    ? value
    : fromDrawingPaletteToken(value)
      ?? (() => {
        const varName = /^var\(--([\w-]+)\)$/.exec(value)?.[1];
        return varName && isPaletteColorToken(varName) ? varName : null;
      })();
  if (paletteToken) return resolvedPaletteHex(paletteToken, mode);
  const varName = value.startsWith("$") ? value.slice(1) : /^var\(--([\w-]+)\)$/.exec(value)?.[1];
  return (varName ? readCssHex(`--${varName}`) : null) ?? FALLBACK_PICKED_COLOR;
}
