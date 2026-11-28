import { isHexColor, type HexColor } from "./colors";

export const INDICATOR_MIN_CONTRAST = 3.5;

const LIGHT_BACKGROUND_LUMINANCE = 0.18;
const MAX_CACHE_ENTRIES = 512;
const GAMUT_EPSILON = 1e-4;
const ADAPT_CACHE = new Map<string, HexColor>();

type Rgb = readonly [r: number, g: number, b: number];

interface Oklch {
  readonly l: number;
  readonly c: number;
  readonly h: number;
}

function parseHexRgb(value: string | undefined): Rgb | null {
  if (typeof value !== "string") return null;
  const clean = value.trim();
  if (!isHexColor(clean)) return null;
  return [
    Number.parseInt(clean.slice(1, 3), 16),
    Number.parseInt(clean.slice(3, 5), 16),
    Number.parseInt(clean.slice(5, 7), 16),
  ];
}

function channelHex(value: number): string {
  return Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0").toUpperCase();
}

function rgbToHex([r, g, b]: Rgb): HexColor {
  return `#${channelHex(r)}${channelHex(g)}${channelHex(b)}` as HexColor;
}

function srgbToLinear(channel: number): number {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(value: number): number {
  const clamped = Math.max(0, value);
  const encoded = clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * (clamped ** (1 / 2.4)) - 0.055;
  return encoded * 255;
}

function luminanceOfRgb([r, g, b]: Rgb): number {
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

function contrastOfLuminance(a: number, b: number): number {
  const hi = Math.max(a, b);
  const lo = Math.min(a, b);
  return (hi + 0.05) / (lo + 0.05);
}

export function contrastRatioHex(foregroundHex: string, backgroundHex: string, alpha = 1): number {
  const fg = parseHexRgb(foregroundHex);
  const bg = parseHexRgb(backgroundHex);
  if (!fg || !bg) return 1;
  const clampedAlpha = Math.max(0, Math.min(1, alpha));
  const composite: Rgb = [
    fg[0] * clampedAlpha + bg[0] * (1 - clampedAlpha),
    fg[1] * clampedAlpha + bg[1] * (1 - clampedAlpha),
    fg[2] * clampedAlpha + bg[2] * (1 - clampedAlpha),
  ];
  return contrastOfLuminance(luminanceOfRgb(composite), luminanceOfRgb(bg));
}

export function isLightHex(hex: string | undefined): boolean {
  if (!hex) return false;
  const clean = hex.trim();
  const full = /^#[0-9a-f]{3}$/i.test(clean)
    ? `#${clean[1]}${clean[1]}${clean[2]}${clean[2]}${clean[3]}${clean[3]}`
    : clean;
  const rgb = parseHexRgb(full);
  if (!rgb) return false;
  return luminanceOfRgb(rgb) > LIGHT_BACKGROUND_LUMINANCE;
}

function srgbToOklch([r, g, b]: Rgb): Oklch {
  const lr = srgbToLinear(r);
  const lg = srgbToLinear(g);
  const lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const lightness = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const bAxis = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  const chroma = Math.hypot(a, bAxis);
  const hue = chroma < 1e-6 ? 0 : ((Math.atan2(bAxis, a) * 180) / Math.PI + 360) % 360;
  return { l: lightness, c: chroma, h: hue };
}

function oklchToLinearRgb(l: number, c: number, h: number): Rgb {
  const rad = (h * Math.PI) / 180;
  const a = c * Math.cos(rad);
  const b = c * Math.sin(rad);
  const lPrime = l + 0.3963377774 * a + 0.2158037573 * b;
  const mPrime = l - 0.1055613458 * a - 0.0638541728 * b;
  const sPrime = l - 0.0894841775 * a - 1.2914855480 * b;
  const lCube = lPrime * lPrime * lPrime;
  const mCube = mPrime * mPrime * mPrime;
  const sCube = sPrime * sPrime * sPrime;
  return [
    +4.0767416621 * lCube - 3.3077115913 * mCube + 0.2309699292 * sCube,
    -1.2684380046 * lCube + 2.6097574011 * mCube - 0.3413193965 * sCube,
    -0.0041960863 * lCube - 0.7034186147 * mCube + 1.7076147010 * sCube,
  ];
}

function isInSrgbGamut([r, g, b]: Rgb): boolean {
  return (
    r >= -GAMUT_EPSILON && r <= 1 + GAMUT_EPSILON
    && g >= -GAMUT_EPSILON && g <= 1 + GAMUT_EPSILON
    && b >= -GAMUT_EPSILON && b <= 1 + GAMUT_EPSILON
  );
}

function oklchToSrgbGamutMapped(l: number, c: number, h: number): Rgb {
  const clampedL = Math.max(0, Math.min(1, l));
  const direct = oklchToLinearRgb(clampedL, c, h);
  if (isInSrgbGamut(direct)) {
    return [linearToSrgb(direct[0]), linearToSrgb(direct[1]), linearToSrgb(direct[2])];
  }
  let lo = 0;
  let hi = c;
  for (let i = 0; i < 18; i++) {
    const mid = (lo + hi) * 0.5;
    if (isInSrgbGamut(oklchToLinearRgb(clampedL, mid, h))) lo = mid;
    else hi = mid;
  }
  const mapped = oklchToLinearRgb(clampedL, lo, h);
  return [linearToSrgb(mapped[0]), linearToSrgb(mapped[1]), linearToSrgb(mapped[2])];
}

function cacheSet(key: string, value: HexColor): HexColor {
  if (ADAPT_CACHE.size >= MAX_CACHE_ENTRIES) ADAPT_CACHE.clear();
  ADAPT_CACHE.set(key, value);
  return value;
}

export function adaptHexForBackground(
  hex: HexColor,
  backgroundHex: string | undefined,
  minContrast = INDICATOR_MIN_CONTRAST,
  alpha = 1,
): HexColor {
  const fg = parseHexRgb(hex);
  const bg = parseHexRgb(backgroundHex);
  if (!fg || !bg || typeof backgroundHex !== "string") return hex;
  const clampedAlpha = Math.max(0, Math.min(1, alpha));
  const cacheKey = `${hex.toUpperCase()}|${backgroundHex.trim().toUpperCase()}|${minContrast}|${clampedAlpha}`;
  const cached = ADAPT_CACHE.get(cacheKey);
  if (cached) return cached;

  const bgLum = luminanceOfRgb(bg);
  const initialComposite: Rgb = [
    fg[0] * clampedAlpha + bg[0] * (1 - clampedAlpha),
    fg[1] * clampedAlpha + bg[1] * (1 - clampedAlpha),
    fg[2] * clampedAlpha + bg[2] * (1 - clampedAlpha),
  ];
  if (contrastOfLuminance(luminanceOfRgb(initialComposite), bgLum) >= minContrast) {
    return cacheSet(cacheKey, hex);
  }

  const orig = srgbToOklch(fg);
  const lightBg = bgLum > LIGHT_BACKGROUND_LUMINANCE;
  let lo = lightBg ? 0 : orig.l;
  let hi = lightBg ? orig.l : 1;
  let best: HexColor = (lightBg ? "#000000" : "#FFFFFF") as HexColor;

  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) * 0.5;
    const candidateRgb = oklchToSrgbGamutMapped(mid, orig.c, orig.h);
    const candidateHex = rgbToHex(candidateRgb);
    const ratio = contrastRatioHex(candidateHex, backgroundHex, clampedAlpha);
    if (ratio >= minContrast) {
      best = candidateHex;
      if (lightBg) lo = mid;
      else hi = mid;
    } else if (lightBg) {
      hi = mid;
    } else {
      lo = mid;
    }
  }

  return cacheSet(cacheKey, best);
}

export function adaptColorForBackground(
  color: string,
  backgroundHex: string,
  minContrast = INDICATOR_MIN_CONTRAST,
  alpha = 1,
): string {
  return isHexColor(color) ? adaptHexForBackground(color, backgroundHex, minContrast, alpha) : color;
}
