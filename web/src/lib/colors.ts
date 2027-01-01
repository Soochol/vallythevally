export type ThemeMode = "dark" | "light";
export type HexColor = string & { readonly __brand: "HexColor" };

export const isHexColor = (value: unknown): value is HexColor => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);

export function normalizeHex(value: string): HexColor | null {
  const raw = value.trim().replace(/^#/, "");
  const full = /^[0-9a-f]{3}$/i.test(raw) ? [...raw].map((c) => c + c).join("") : raw;
  const color = `#${full.toUpperCase()}`;
  return isHexColor(color) ? color : null;
}

const HUES = ["빨강", "주황", "노랑", "라임", "초록", "청록", "하늘", "파랑", "보라", "분홍"] as const;
const GRAYS = ["흰색", "회색 1", "회색 2", "회색 3", "회색 4", "회색 5", "회색 6", "회색 7", "회색 8", "회색 9"] as const;

export const PALETTE_HUES = ["red", "orange", "yellow", "lime", "green", "teal", "sky", "blue", "purple", "pink"] as const;
export const PALETTE_TONES = ["strong", "base", "soft"] as const;
export const PALETTE_GRAYS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] as const;

export type PaletteHue = (typeof PALETTE_HUES)[number];
export type PaletteTone = (typeof PALETTE_TONES)[number];
export type PaletteGrayStep = (typeof PALETTE_GRAYS)[number];
export type PaletteColorToken = `pal-${PaletteHue}-${PaletteTone}` | `pal-gray-${PaletteGrayStep}`;
export type DrawingPaletteToken = `$${PaletteColorToken}`;

export interface PaletteSwatch {
  readonly token: PaletteColorToken;
  readonly name: string;
  readonly css: `var(--${PaletteColorToken})`;
}

export interface PaletteRow {
  readonly label: string;
  readonly swatches: readonly PaletteSwatch[];
}

function requireHex(value: string): HexColor {
  const color = normalizeHex(value);
  if (!color) throw new Error("색상표 값이 올바르지 않습니다");
  return color;
}

export const paletteCssVar = (token: PaletteColorToken): `var(--${PaletteColorToken})` => `var(--${token})`;

const PALETTE_TONE_ROW: Record<PaletteTone, { readonly label: string; readonly prefix: string }> = {
  strong: { label: "강하게", prefix: "강한 " },
  base: { label: "기본", prefix: "" },
  soft: { label: "약하게", prefix: "약한 " },
};

export const PALETTE_TABLE: readonly PaletteRow[] = [
  ...PALETTE_TONES.map((tone) => ({
    label: PALETTE_TONE_ROW[tone].label,
    swatches: PALETTE_HUES.map((hue, index): PaletteSwatch => {
      const token: PaletteColorToken = `pal-${hue}-${tone}`;
      return { token, name: `${PALETTE_TONE_ROW[tone].prefix}${HUES[index]!}`, css: paletteCssVar(token) };
    }),
  })),
  {
    label: "무채색",
    swatches: PALETTE_GRAYS.map((step): PaletteSwatch => {
      const token: PaletteColorToken = `pal-gray-${step}`;
      return { token, name: `무채색 ${step}`, css: paletteCssVar(token) };
    }),
  },
];

export const PALETTE_TOKENS: readonly PaletteColorToken[] = PALETTE_TABLE.flatMap((row) =>
  row.swatches.map((swatch) => swatch.token),
);

const PALETTE_TOKEN_SET: ReadonlySet<string> = new Set(PALETTE_TOKENS);

const PALETTE_NAME_MAP: ReadonlyMap<PaletteColorToken, string> = new Map(
  PALETTE_TABLE.flatMap((row) => row.swatches.map((swatch) => [swatch.token, swatch.name] as const)),
);

export const PALETTE_HEX: Readonly<Record<ThemeMode, Readonly<Record<PaletteColorToken, HexColor>>>> = {
  dark: {
    "pal-red-strong": requireHex("#FBA7AA"),
    "pal-orange-strong": requireHex("#F6AD87"),
    "pal-yellow-strong": requireHex("#D2BD70"),
    "pal-lime-strong": requireHex("#ADC77E"),
    "pal-green-strong": requireHex("#86CD9B"),
    "pal-teal-strong": requireHex("#69CFBB"),
    "pal-sky-strong": requireHex("#63CCDF"),
    "pal-blue-strong": requireHex("#98BFFE"),
    "pal-purple-strong": requireHex("#C1B5FC"),
    "pal-pink-strong": requireHex("#EFA8D4"),
    "pal-red-base": requireHex("#EE6D76"),
    "pal-orange-base": requireHex("#E77733"),
    "pal-yellow-base": requireHex("#B29400"),
    "pal-lime-base": requireHex("#7DA315"),
    "pal-green-base": requireHex("#20AC5F"),
    "pal-teal-base": requireHex("#00A993"),
    "pal-sky-base": requireHex("#00A5BB"),
    "pal-blue-base": requireHex("#5995F8"),
    "pal-purple-base": requireHex("#9D85F4"),
    "pal-pink-base": requireHex("#DD70B8"),
    "pal-red-soft": requireHex("#B74B54"),
    "pal-orange-soft": requireHex("#B15416"),
    "pal-yellow-soft": requireHex("#846D00"),
    "pal-lime-soft": requireHex("#5B7800"),
    "pal-green-soft": requireHex("#008042"),
    "pal-teal-soft": requireHex("#007D6C"),
    "pal-sky-soft": requireHex("#007A8A"),
    "pal-blue-soft": requireHex("#3B6DC0"),
    "pal-purple-soft": requireHex("#7560BC"),
    "pal-pink-soft": requireHex("#A94E8B"),
    "pal-gray-1": requireHex("#E8ECF1"),
    "pal-gray-2": requireHex("#CFD4D8"),
    "pal-gray-3": requireHex("#B9BEC2"),
    "pal-gray-4": requireHex("#A5A9AE"),
    "pal-gray-5": requireHex("#92979B"),
    "pal-gray-6": requireHex("#818589"),
    "pal-gray-7": requireHex("#707479"),
    "pal-gray-8": requireHex("#616569"),
    "pal-gray-9": requireHex("#525659"),
    "pal-gray-10": requireHex("#43474B"),
  },
  light: {
    "pal-red-strong": requireHex("#82212F"),
    "pal-orange-strong": requireHex("#763100"),
    "pal-yellow-strong": requireHex("#544400"),
    "pal-lime-strong": requireHex("#394C00"),
    "pal-green-strong": requireHex("#005128"),
    "pal-teal-strong": requireHex("#004F44"),
    "pal-sky-strong": requireHex("#004D59"),
    "pal-blue-strong": requireHex("#16438B"),
    "pal-purple-strong": requireHex("#4C3788"),
    "pal-pink-strong": requireHex("#76265E"),
    "pal-red-base": requireHex("#B63043"),
    "pal-orange-base": requireHex("#A44700"),
    "pal-yellow-base": requireHex("#776100"),
    "pal-lime-base": requireHex("#516C00"),
    "pal-green-base": requireHex("#00723A"),
    "pal-teal-base": requireHex("#007061"),
    "pal-sky-base": requireHex("#006D7D"),
    "pal-blue-base": requireHex("#215FC4"),
    "pal-purple-base": requireHex("#6D4EBF"),
    "pal-pink-base": requireHex("#A63685"),
    "pal-red-soft": requireHex("#DF5F6A"),
    "pal-orange-soft": requireHex("#D96923"),
    "pal-yellow-soft": requireHex("#A38600"),
    "pal-lime-soft": requireHex("#719400"),
    "pal-green-soft": requireHex("#009D53"),
    "pal-teal-soft": requireHex("#009A86"),
    "pal-sky-soft": requireHex("#0096AB"),
    "pal-blue-soft": requireHex("#4C87E9"),
    "pal-purple-soft": requireHex("#9177E5"),
    "pal-pink-soft": requireHex("#CE63AB"),
    "pal-gray-1": requireHex("#24272A"),
    "pal-gray-2": requireHex("#34373B"),
    "pal-gray-3": requireHex("#43464A"),
    "pal-gray-4": requireHex("#515458"),
    "pal-gray-5": requireHex("#606368"),
    "pal-gray-6": requireHex("#6F7378"),
    "pal-gray-7": requireHex("#808388"),
    "pal-gray-8": requireHex("#91959A"),
    "pal-gray-9": requireHex("#A4A8AD"),
    "pal-gray-10": requireHex("#B8BCC1"),
  },
};

export const isPaletteColorToken = (value: unknown): value is PaletteColorToken =>
  typeof value === "string" && PALETTE_TOKEN_SET.has(value);

export const isDrawingPaletteToken = (value: unknown): value is DrawingPaletteToken =>
  typeof value === "string" && value.startsWith("$") && PALETTE_TOKEN_SET.has(value.slice(1));

export const toDrawingPaletteToken = (token: PaletteColorToken): DrawingPaletteToken => `$${token}`;

export function fromDrawingPaletteToken(value: string): PaletteColorToken | null {
  if (!value.startsWith("$")) return null;
  const token = value.slice(1);
  return isPaletteColorToken(token) ? token : null;
}

export const paletteTokenName = (token: PaletteColorToken): string => PALETTE_NAME_MAP.get(token) ?? token;

export const paletteHex = (token: PaletteColorToken, mode: ThemeMode): HexColor => PALETTE_HEX[mode][token];

export function shiftPaletteToken(token: PaletteColorToken, offset: number): PaletteColorToken {
  if (offset === 0) return token;
  for (const row of PALETTE_TABLE) {
    const index = row.swatches.findIndex((swatch) => swatch.token === token);
    if (index >= 0) {
      const length = row.swatches.length;
      return row.swatches[((index + offset) % length + length) % length]!.token;
    }
  }
  return token;
}

export interface ColorSwatch { name: string; color: HexColor }
export interface ColorTableRow { label: string; swatches: readonly ColorSwatch[] }

function tableRow(label: string, names: readonly string[], values: readonly string[]): ColorTableRow {
  const swatches = values.map((value, i) => {
    const color = normalizeHex(value);
    if (!color) throw new Error("색상표 값이 올바르지 않습니다");
    return { name: names[i] ?? color, color };
  });
  return { label, swatches };
}

export const COLOR_TABLE: readonly ColorTableRow[] = [
  tableRow("밝게", HUES.map((hue) => `밝은 ${hue}`), ["#FFA3AB", "#FFC7A1", "#F6E3A0", "#DEF9A6", "#B0E8C2", "#A6E7DA", "#A5E1EC", "#A9C9FF", "#D4C8FF", "#F6C3E3"]),
  tableRow("기본", HUES, ["#FF6B78", "#F4935F", "#EBD06F", "#C7F36B", "#7FD69A", "#5FCDB8", "#6EC7D8", "#73A8FF", "#A48CFA", "#EE9DD0"]),
  tableRow("진하게", HUES.map((hue) => `진한 ${hue}`), ["#D9485A", "#D97A45", "#C29A45", "#94C23C", "#4CA977", "#42A99D", "#459DBD", "#4A7FE0", "#8B74E0", "#CC6BA8"]),
  tableRow("무채색", GRAYS, ["#FFFFFF", "#F0F4EC", "#D7DED1", "#C6CEC0", "#AEB8A8", "#98A391", "#87947F", "#78836F", "#5F695A", "#465044"]),
];

export const PRESET_COLORS: readonly HexColor[] = COLOR_TABLE.flatMap((row) => row.swatches.map((swatch) => swatch.color));

const TV_HUES = ["빨강", "주황", "노랑", "초록", "청록", "하늘", "파랑", "남색", "보라", "분홍"] as const;

export const TV_GRAY_SWATCHES: readonly ColorSwatch[] = tableRow("무채색", GRAYS, [
  "#FFFFFF", "#E0E3EB", "#B2B5BE", "#9598A1", "#787B86", "#5D606B", "#434651", "#2A2E39", "#181B22", "#000000",
]).swatches;

export const TV_COLOR_MATRIX: readonly ColorTableRow[] = [
  tableRow("원색", TV_HUES, ["#F23645", "#FF9800", "#FFEB3B", "#4CAF50", "#089981", "#00BCD4", "#2962FF", "#673AB7", "#9C27B0", "#E91E63"]),
  tableRow("아주 밝게", TV_HUES.map((hue) => `아주 밝은 ${hue}`), ["#FCCBCD", "#FFE0B2", "#FFF9C4", "#C8E6C9", "#ACE5DC", "#B2EBF2", "#BBD9FB", "#D1C4E9", "#E1BEE7", "#F8BBD0"]),
  tableRow("밝게", TV_HUES.map((hue) => `밝은 ${hue}`), ["#FAA1A4", "#FFCC80", "#FFF59D", "#A5D6A7", "#70CCBD", "#80DEEA", "#90BFF9", "#B39DDB", "#CE93D8", "#F48FB1"]),
  tableRow("중간", TV_HUES.map((hue) => `중간 ${hue}`), ["#F77C80", "#FFB74D", "#FFF176", "#81C784", "#42BDA8", "#4DD0E1", "#5B9CF6", "#9575CD", "#BA68C8", "#F06292"]),
  tableRow("진하게", TV_HUES.map((hue) => `진한 ${hue}`), ["#CC2F3C", "#F57C00", "#FBC02D", "#388E3C", "#06806B", "#0097A7", "#1848CC", "#512DA8", "#7B1FA2", "#C2185B"]),
  tableRow("아주 진하게", TV_HUES.map((hue) => `아주 진한 ${hue}`), ["#801922", "#E65100", "#F57F17", "#1B5E20", "#056656", "#006064", "#0C3299", "#311B92", "#4A148C", "#880E4F"]),
];

export const FALLBACK_PICKED_COLOR = "#C7F36B" as HexColor;

export const sameColor = (a: string, b: string): boolean => a.toUpperCase() === b.toUpperCase();

export function colorName(color: HexColor): string {
  const all = [...COLOR_TABLE, ...TV_COLOR_MATRIX].flatMap((row) => row.swatches).concat(TV_GRAY_SWATCHES);
  return all.find((swatch) => sameColor(swatch.color, color))?.name ?? color.toUpperCase();
}

export interface HsvColor { h: number; s: number; v: number }

export function hexToHsv(hex: HexColor): HsvColor {
  const r = parseInt(hex.slice(1, 3), 16) / 255;
  const g = parseInt(hex.slice(3, 5), 16) / 255;
  const b = parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  let h = 0;
  if (delta > 0) {
    if (max === r) h = ((g - b) / delta) % 6;
    else if (max === g) h = (b - r) / delta + 2;
    else h = (r - g) / delta + 4;
  }
  return { h: (h * 60 + 360) % 360, s: max === 0 ? 0 : delta / max, v: max };
}

export function hsvToHex({ h, s, v }: HsvColor): HexColor {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const rgb = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  const text = `#${rgb.map((n) => Math.round((n + m) * 255).toString(16).padStart(2, "0")).join("")}`;
  const color = normalizeHex(text);
  if (!color) throw new Error("색상 범위가 올바르지 않습니다");
  return color;
}

export const lineCssColor = (color: PaletteColorToken | HexColor): string => (isPaletteColorToken(color) ? paletteCssVar(color) : color);
