import { normalizeHex } from "../lib/colors";
import { themeFromKey, type Theme, type ThemeKey } from "../persist/theme";

export interface Rgba { r: number; g: number; b: number; a: number }

const HEX_COLOR = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;
const FUNCTION_COLOR = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i;

export function parseColor(value: string): Rgba {
  const text = value.trim();
  const hex = HEX_COLOR.exec(text.startsWith("#") ? normalizeHex(text) ?? "" : "");
  if (hex) return { r: parseInt(hex[1]!, 16), g: parseInt(hex[2]!, 16), b: parseInt(hex[3]!, 16), a: 1 };
  const fn = FUNCTION_COLOR.exec(text);
  if (fn) return { r: Number(fn[1]), g: Number(fn[2]), b: Number(fn[3]), a: fn[4] === undefined ? 1 : Number(fn[4]) };
  throw new Error(`색 값을 읽을 수 없다: ${value}`);
}

export function over(top: Rgba, base: Rgba): Rgba {
  const mix = (t: number, b: number) => t * top.a + b * (1 - top.a);
  return { r: mix(top.r, base.r), g: mix(top.g, base.g), b: mix(top.b, base.b), a: 1 };
}

const linear = (channel: number): number => {
  const c = channel / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

const delinear = (value: number): number => {
  const c = Math.min(1, Math.max(0, value));
  return 255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
};

export type ColorVision = "normal" | "protan" | "deutan" | "tritan";

export const COLOR_VISIONS = ["normal", "protan", "deutan", "tritan"] as const satisfies readonly ColorVision[];

const MACHADO_2009: Record<Exclude<ColorVision, "normal">, readonly (readonly [number, number, number])[]> = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  tritan: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};

export function simulateCvd(color: Rgba, vision: ColorVision): Rgba {
  if (vision === "normal") return color;
  const [r, g, b] = [linear(color.r), linear(color.g), linear(color.b)];
  const [nr, ng, nb] = MACHADO_2009[vision].map(([x, y, z]) => delinear(x * r + y * g + z * b)) as [number, number, number];
  return { r: nr, g: ng, b: nb, a: color.a };
}

const luminance = ({ r, g, b }: Rgba): number => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);

export function contrastRatio(a: Rgba, b: Rgba): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

function lab({ r, g, b }: Rgba): [number, number, number] {
  const [lr, lg, lb] = [linear(r), linear(g), linear(b)];
  const x = (0.4124564 * lr + 0.3575761 * lg + 0.1804375 * lb) / 0.95047;
  const y = 0.2126729 * lr + 0.7151522 * lg + 0.072175 * lb;
  const z = (0.0193339 * lr + 0.119192 * lg + 0.9503041 * lb) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : ((24389 / 27) * t + 16) / 116);
  const [fx, fy, fz] = [f(x), f(y), f(z)];
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}

const radians = (degrees: number): number => (degrees * Math.PI) / 180;
const degrees = (rad: number): number => ((rad * 180) / Math.PI + 360) % 360;
const POW7_25 = 25 ** 7;

export interface Oklch { l: number; c: number; h: number }

export function toOklch({ r, g, b }: Rgba): Oklch {
  const [lr, lg, lb] = [linear(r), linear(g), linear(b)];
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  const lightness = 0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s;
  const bAxis = 0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s;
  const c = Math.hypot(a, bAxis);
  return { l: lightness, c, h: c < 1e-7 ? 0 : degrees(Math.atan2(bAxis, a)) };
}

export function hueDistance(first: number, second: number): number {
  const diff = (((first - second) % 360) + 360) % 360;
  return diff > 180 ? 360 - diff : diff;
}

export function deltaE2000(first: Rgba, second: Rgba): number {
  const [l1, a1, b1] = lab(first);
  const [l2, a2, b2] = lab(second);
  const meanChroma = (Math.hypot(a1, b1) + Math.hypot(a2, b2)) / 2;
  const g = 0.5 * (1 - Math.sqrt(meanChroma ** 7 / (meanChroma ** 7 + POW7_25)));
  const [a1p, a2p] = [(1 + g) * a1, (1 + g) * a2];
  const [c1, c2] = [Math.hypot(a1p, b1), Math.hypot(a2p, b2)];
  const [h1, h2] = [c1 === 0 ? 0 : degrees(Math.atan2(b1, a1p)), c2 === 0 ? 0 : degrees(Math.atan2(b2, a2p))];
  const dL = l2 - l1;
  const dC = c2 - c1;
  let dh = 0;
  if (c1 * c2 !== 0) {
    dh = h2 - h1;
    if (dh > 180) dh -= 360;
    else if (dh < -180) dh += 360;
  }
  const dH = 2 * Math.sqrt(c1 * c2) * Math.sin(radians(dh / 2));
  const meanL = (l1 + l2) / 2;
  const meanC = (c1 + c2) / 2;
  let meanH = h1 + h2;
  if (c1 * c2 !== 0) {
    if (Math.abs(h1 - h2) <= 180) meanH /= 2;
    else meanH = (meanH + (h1 + h2 < 360 ? 360 : -360)) / 2;
  }
  const t = 1 - 0.17 * Math.cos(radians(meanH - 30)) + 0.24 * Math.cos(radians(2 * meanH)) + 0.32 * Math.cos(radians(3 * meanH + 6)) - 0.2 * Math.cos(radians(4 * meanH - 63));
  const rotation = -Math.sin(radians(60 * Math.exp(-(((meanH - 275) / 25) ** 2)))) * 2 * Math.sqrt(meanC ** 7 / (meanC ** 7 + POW7_25));
  const sl = 1 + (0.015 * (meanL - 50) ** 2) / Math.sqrt(20 + (meanL - 50) ** 2);
  const sc = 1 + 0.045 * meanC;
  const sh = 1 + 0.015 * meanC * t;
  return Math.sqrt((dL / sl) ** 2 + (dC / sc) ** 2 + (dH / sh) ** 2 + rotation * (dC / sc) * (dH / sh));
}

export function parseCustomProperties(css: string): Map<string, string> {
  const properties = new Map<string, string>();
  for (const match of css.matchAll(/(--[\w-]+)\s*:\s*([^;{}]+);/g)) {
    if (!properties.has(match[1]!)) properties.set(match[1]!, match[2]!.trim());
  }
  return properties;
}

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function applyBlock(css: string, selector: string, properties: Map<string, string>): void {
  const match = new RegExp(`(?:^|\\n)\\s*${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`).exec(css);
  if (!match) throw new Error(`${selector} 블록이 tokens.css에 없다`);
  for (const [name, value] of parseCustomProperties(match[1]!)) properties.set(name, value);
}

export function parseThemeProperties(css: string, theme: ThemeKey | Theme): Map<string, string> {
  const resolved = typeof theme === "string" ? themeFromKey(theme) : theme;
  const rootMatch = /:root(?:\s*,\s*\[data-theme="dark"\])?\s*\{([^}]*)\}/.exec(css);
  const properties = parseCustomProperties(rootMatch?.[1] ?? css);
  if (resolved.mode === "light") applyBlock(css, '[data-theme="light"]', properties);
  return properties;
}
