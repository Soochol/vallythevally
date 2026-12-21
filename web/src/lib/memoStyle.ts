import type { MemoEffect } from "../api/generated/MemoEffect";
import type { WatchGroup } from "../api/generated/WatchGroup";
import { type HexColor, isHexColor } from "./colors";

export type Rgb = readonly [r: number, g: number, b: number];
export type MemoThemeMode = "dark" | "light";

export interface MemoColorSwatch {
  readonly hex: HexColor;
  readonly name: string;
}

export interface MemoColorRow {
  readonly label: string;
  readonly swatches: readonly MemoColorSwatch[];
}

export interface MemoEffectSpec {
  readonly id: MemoEffect;
  readonly label: string;
  readonly description: string;
}

export interface MemoPaintStyle {
  readonly background?: string;
  readonly boxShadow?: string;
  readonly color?: string;
}

export interface MemoPaintResult {
  readonly bg: string;
  readonly bgRgb: Rgb;
  readonly fg: HexColor;
}

export interface MemoRowPaintInput {
  readonly color: string | undefined;
  readonly opacity?: number | undefined;
  readonly effect?: MemoEffect | undefined;
  readonly iconTint?: boolean | undefined;
  readonly mode: MemoThemeMode;
  readonly hasContent: boolean;
}

export interface MemoRowPaint {
  readonly color: HexColor | undefined;
  readonly opacity: number;
  readonly effect: MemoEffect;
  readonly rowStyle: MemoPaintStyle | undefined;
  readonly chipStyle: MemoPaintStyle | undefined;
  readonly iconColor: HexColor | undefined;
  readonly iconBgRgb: Rgb;
}

export interface LastMemoStyle {
  readonly color: HexColor | null;
  readonly opacity: number;
  readonly effect: MemoEffect;
}

const HUE_NAMES = ["빨강", "주황", "노랑", "라임", "초록", "청록", "하늘", "파랑", "보라", "분홍"] as const;

const asHex = (value: string): HexColor => value.toUpperCase() as HexColor;

const buildRow = (label: string, prefix: string, hexes: readonly string[]): MemoColorRow => ({
  label,
  swatches: hexes.map((hex, index) => ({
    hex: asHex(hex),
    name: `${prefix}${HUE_NAMES[index]!}`,
  })),
});

export const MEMO_PALETTE: readonly MemoColorRow[] = [
  buildRow("강하게", "강한 ", ["#82212F", "#763100", "#544400", "#394C00", "#005128", "#004F44", "#004D59", "#16438B", "#4C3788", "#76265E"]),
  buildRow("기본", "기본 ", ["#B63043", "#A44700", "#776100", "#516C00", "#00723A", "#007061", "#006D7D", "#215FC4", "#6D4EBF", "#A63685"]),
  buildRow("약하게", "약한 ", ["#DF5F6A", "#D96923", "#A38600", "#719400", "#009D53", "#009A86", "#0096AB", "#4C87E9", "#9177E5", "#CE63AB"]),
  {
    label: "무채색",
    swatches: ["#24272A", "#34373B", "#43464A", "#515458", "#606368", "#6F7378", "#808388", "#91959A", "#A4A8AD", "#B8BCC1"].map(
      (hex, index) => ({ hex: asHex(hex), name: `무채색 ${index + 1}` }),
    ),
  },
];

export const MEMO_PALETTE_HEXES: readonly HexColor[] = MEMO_PALETTE.flatMap((row) => row.swatches.map((swatch) => swatch.hex));

const SWATCH_NAME_BY_HEX: ReadonlyMap<string, string> = new Map(
  MEMO_PALETTE.flatMap((row) => row.swatches.map((swatch) => [swatch.hex, swatch.name] as const)),
);

export const DEFAULT_MEMO_OPACITY = 35;
export const MIN_MEMO_OPACITY = 10;
export const MAX_MEMO_OPACITY = 100;
export const DEFAULT_MEMO_EFFECT: MemoEffect = "fade";
export const PREVIEW_FALLBACK_HEX: HexColor = asHex("#6F7378");

export const MEMO_EFFECTS: readonly MemoEffectSpec[] = [
  { id: "flat", label: "평면", description: "고른 농도로 줄 전체를 고르게 칠함" },
  { id: "fade", label: "흐려짐", description: "왼쪽은 진하고 오른쪽으로 갈수록 사라짐" },
  { id: "edge", label: "왼쪽 막대", description: "왼쪽 3px 진한 막대 + 옅은 면" },
  { id: "line", label: "밑줄", description: "아래 2px 선 + 위로 옅어지는 면. 묶음 머리처럼 보임" },
  { id: "chip", label: "꼬리표", description: "줄은 비우고 아이콘·글자만 둥근 꼬리표로 감쌈" },
  { id: "sheen", label: "광택", description: "위쪽 1px 밝은 선과 아래로 살짝 짙어지는 면" },
  { id: "hatch", label: "빗금", description: "옅은 면 위에 가는 사선 무늬. 빈칸 구분용으로 좋음" },
];

const MEMO_EFFECT_SET: ReadonlySet<string> = new Set(MEMO_EFFECTS.map((effect) => effect.id));

export const isMemoEffect = (value: unknown): value is MemoEffect => typeof value === "string" && MEMO_EFFECT_SET.has(value);

export const clampMemoOpacity = (value: number): number =>
  Math.max(MIN_MEMO_OPACITY, Math.min(MAX_MEMO_OPACITY, Math.round(value)));

export const LEGACY_MEMO_COLORS: Readonly<Record<string, HexColor>> = {
  gray: asHex("#6F7378"),
  yellow: asHex("#776100"),
  orange: asHex("#A44700"),
  green: asHex("#00723A"),
  teal: asHex("#007061"),
  purple: asHex("#6D4EBF"),
  pink: asHex("#A63685"),
};

export const LEGACY_MEMO_ICONS: Readonly<Record<string, string>> = {
  bolt: "zap",
  chip: "cpu",
  battery: "battery-full",
  flask: "flask-conical",
  coin: "coins",
};

export function migrateMemoColor(color: string | undefined): HexColor | undefined {
  if (color === undefined) return undefined;
  if (Object.hasOwn(LEGACY_MEMO_COLORS, color)) return LEGACY_MEMO_COLORS[color];
  if (isHexColor(color)) return asHex(color);
  return undefined;
}

export function migrateMemoIcon(icon: string | undefined): string | undefined {
  if (icon === undefined) return undefined;
  return Object.hasOwn(LEGACY_MEMO_ICONS, icon) ? LEGACY_MEMO_ICONS[icon] : icon;
}

export function migrateWatchGroup(group: WatchGroup): WatchGroup {
  const nextColor = migrateMemoColor(group.color);
  const nextIcon = migrateMemoIcon(group.icon);
  if (nextColor === group.color && nextIcon === group.icon) return group;
  const next: WatchGroup = {
    id: group.id,
    name: group.name,
    ...(nextIcon === undefined ? {} : { icon: nextIcon }),
    ...(nextColor === undefined ? {} : { color: nextColor }),
    ...(group.opacity === undefined ? {} : { opacity: group.opacity }),
    ...(group.effect === undefined ? {} : { effect: group.effect }),
    ...(group.iconTint ? { iconTint: true } : {}),
    symbols: group.symbols,
  };
  return next;
}

export function memoColorLabel(color: string): string | null {
  const hex = migrateMemoColor(color);
  if (hex === undefined) return null;
  return SWATCH_NAME_BY_HEX.get(hex) ?? hex;
}

const DARK_SURFACE: Rgb = [21, 24, 28];
const LIGHT_SURFACE: Rgb = [255, 255, 255];
const LIGHT_TEXT_HEX: HexColor = asHex("#ECEEF1");
const DARK_TEXT_HEX: HexColor = asHex("#16181C");
const PURE_WHITE_HEX: HexColor = asHex("#FFFFFF");
const PURE_BLACK_HEX: HexColor = asHex("#000000");
const LIGHT_TEXT_RGB: Rgb = [236, 238, 241];
const DARK_TEXT_RGB: Rgb = [22, 24, 28];
const PURE_WHITE_RGB: Rgb = [255, 255, 255];
const PURE_BLACK_RGB: Rgb = [0, 0, 0];
const MIN_CONTRAST_RATIO = 4.5;
const LUMINANCE_MIDPOINT = 0.1791287847;

export const surfaceRgb = (mode: MemoThemeMode): Rgb => (mode === "dark" ? DARK_SURFACE : LIGHT_SURFACE);

export function hexToRgb(hex: HexColor): Rgb {
  return [
    parseInt(hex.slice(1, 3), 16),
    parseInt(hex.slice(3, 5), 16),
    parseInt(hex.slice(5, 7), 16),
  ];
}

export function rgbToHex([r, g, b]: Rgb): HexColor {
  const channel = (value: number) => Math.max(0, Math.min(255, Math.round(value))).toString(16).padStart(2, "0");
  return asHex(`#${channel(r)}${channel(g)}${channel(b)}`);
}

const linearizeChannel = (channel: number): number => {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
};

export function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

export function contrastRatioRgb(a: Rgb, b: Rgb): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const lighter = Math.max(la, lb);
  const darker = Math.min(la, lb);
  return (lighter + 0.05) / (darker + 0.05);
}

export function mixRgb(fg: Rgb, bg: Rgb, ratio: number): Rgb {
  return [
    Math.round(fg[0] * ratio + bg[0] * (1 - ratio)),
    Math.round(fg[1] * ratio + bg[1] * (1 - ratio)),
    Math.round(fg[2] * ratio + bg[2] * (1 - ratio)),
  ];
}

const formatRgb = ([r, g, b]: Rgb): string => `rgb(${r}, ${g}, ${b})`;

const formatRgba = ([r, g, b]: Rgb, alphaPct: number): string => `rgba(${r}, ${g}, ${b}, ${(alphaPct / 100).toFixed(3)})`;

export function pickContrastText(bg: Rgb): HexColor {
  const lightRatio = contrastRatioRgb(LIGHT_TEXT_RGB, bg);
  const darkRatio = contrastRatioRgb(DARK_TEXT_RGB, bg);
  if (Math.max(lightRatio, darkRatio) >= MIN_CONTRAST_RATIO) {
    return lightRatio >= darkRatio ? LIGHT_TEXT_HEX : DARK_TEXT_HEX;
  }
  const whiteRatio = contrastRatioRgb(PURE_WHITE_RGB, bg);
  const blackRatio = contrastRatioRgb(PURE_BLACK_RGB, bg);
  return whiteRatio >= blackRatio ? PURE_WHITE_HEX : PURE_BLACK_HEX;
}

export function paintMemo(hex: HexColor, opacityPct: number, mode: MemoThemeMode): MemoPaintResult {
  const bgRgb = mixRgb(hexToRgb(hex), surfaceRgb(mode), opacityPct / 100);
  return {
    bg: formatRgb(bgRgb),
    bgRgb,
    fg: pickContrastText(bgRgb),
  };
}

export function readableIconColor(hex: HexColor, bgRgb: Rgb): HexColor {
  const base = hexToRgb(hex);
  if (contrastRatioRgb(base, bgRgb) >= MIN_CONTRAST_RATIO) return hex;
  const target: Rgb = relativeLuminance(bgRgb) < LUMINANCE_MIDPOINT ? PURE_WHITE_RGB : PURE_BLACK_RGB;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 20; i++) {
    const mid = (lo + hi) / 2;
    const candidate = mixRgb(target, base, mid);
    if (contrastRatioRgb(candidate, bgRgb) >= MIN_CONTRAST_RATIO) hi = mid;
    else lo = mid;
  }
  return rgbToHex(mixRgb(target, base, hi));
}

export function computeMemoRowPaint(input: MemoRowPaintInput): MemoRowPaint {
  const color = migrateMemoColor(input.color);
  const opacity = input.opacity === undefined ? DEFAULT_MEMO_OPACITY : clampMemoOpacity(input.opacity);
  const effect: MemoEffect = input.effect !== undefined && isMemoEffect(input.effect) ? input.effect : DEFAULT_MEMO_EFFECT;
  const surf = surfaceRgb(input.mode);

  if (color === undefined) {
    return {
      color: undefined,
      opacity,
      effect,
      rowStyle: undefined,
      chipStyle: undefined,
      iconColor: undefined,
      iconBgRgb: surf,
    };
  }

  const c = hexToRgb(color);
  const dark = input.mode === "dark";
  const tint = (pct: number) => formatRgb(mixRgb(c, surf, pct / 100));
  const flat = paintMemo(color, opacity, input.mode);

  let rowStyle: MemoPaintStyle | undefined;
  let chipStyle: MemoPaintStyle | undefined;
  let iconBgRgb: Rgb = flat.bgRgb;

  switch (effect) {
    case "fade": {
      const fadeText = paintMemo(color, opacity * 0.8, input.mode);
      rowStyle = {
        background: `linear-gradient(90deg, ${formatRgba(c, opacity)} 0%, ${formatRgba(c, opacity * 0.55)} 45%, ${formatRgba(c, 0)} 92%)`,
        color: fadeText.fg,
      };
      iconBgRgb = flat.bgRgb;
      break;
    }
    case "edge": {
      const edgePaint = paintMemo(color, opacity * 0.45, input.mode);
      rowStyle = {
        background: edgePaint.bg,
        boxShadow: `inset 3px 0 0 ${color}`,
        color: edgePaint.fg,
      };
      iconBgRgb = edgePaint.bgRgb;
      break;
    }
    case "line": {
      const linePaint = paintMemo(color, opacity * 0.35, input.mode);
      const borderColor = dark && relativeLuminance(c) < 0.05 ? tint(70) : color;
      rowStyle = {
        background: `linear-gradient(0deg, ${formatRgba(c, opacity * 0.7)}, ${formatRgba(c, 0)})`,
        boxShadow: `inset 0 -2px 0 ${borderColor}`,
        color: linePaint.fg,
      };
      iconBgRgb = linePaint.bgRgb;
      break;
    }
    case "chip": {
      if (input.hasContent) {
        const chipPaint = paintMemo(color, Math.max(opacity, 30), input.mode);
        chipStyle = {
          background: chipPaint.bg,
          color: chipPaint.fg,
        };
        iconBgRgb = chipPaint.bgRgb;
      } else {
        iconBgRgb = surf;
      }
      break;
    }
    case "sheen": {
      rowStyle = {
        background: `linear-gradient(180deg, ${tint(opacity * 0.8)}, ${tint(Math.min(100, opacity * 1.15))})`,
        boxShadow: `inset 0 1px 0 rgba(255, 255, 255, ${dark ? 0.09 : 0.5}), inset 0 -1px 0 rgba(0, 0, 0, ${dark ? 0.25 : 0.06})`,
        color: flat.fg,
      };
      iconBgRgb = flat.bgRgb;
      break;
    }
    case "hatch": {
      const hatchPaint = paintMemo(color, opacity * 0.6, input.mode);
      rowStyle = {
        background: `repeating-linear-gradient(135deg, ${formatRgba(c, opacity * 0.5)} 0 1px, transparent 1px 6px), ${hatchPaint.bg}`,
        color: hatchPaint.fg,
      };
      iconBgRgb = hatchPaint.bgRgb;
      break;
    }
    case "flat": {
      rowStyle = {
        background: flat.bg,
        color: flat.fg,
      };
      iconBgRgb = flat.bgRgb;
      break;
    }
  }

  const iconColor = input.iconTint ? readableIconColor(color, iconBgRgb) : undefined;

  return {
    color,
    opacity,
    effect,
    rowStyle,
    chipStyle,
    iconColor,
    iconBgRgb,
  };
}

export function computeEffectPreviewPaint(
  hex: HexColor | undefined,
  opacityPct: number,
  effect: MemoEffect,
  mode: MemoThemeMode,
): { readonly barStyle: MemoPaintStyle | undefined; readonly chipDotStyle: MemoPaintStyle | undefined } {
  const previewHex = hex ?? PREVIEW_FALLBACK_HEX;
  const previewOpacity = Math.max(opacityPct, DEFAULT_MEMO_OPACITY);
  const painted = computeMemoRowPaint({
    color: previewHex,
    opacity: previewOpacity,
    effect,
    iconTint: false,
    mode,
    hasContent: true,
  });
  return {
    barStyle: painted.rowStyle,
    chipDotStyle: effect === "chip" ? painted.chipStyle : undefined,
  };
}

export const MEMO_LAST_STORAGE_KEY = "vv.memo-last.v1";

export const DEFAULT_LAST_MEMO_STYLE: LastMemoStyle = {
  color: null,
  opacity: DEFAULT_MEMO_OPACITY,
  effect: DEFAULT_MEMO_EFFECT,
};

export function readLastMemoStyle(): LastMemoStyle {
  try {
    const raw = localStorage.getItem(MEMO_LAST_STORAGE_KEY);
    if (raw === null) return DEFAULT_LAST_MEMO_STYLE;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_LAST_MEMO_STYLE;
    const record = parsed as Record<string, unknown>;
    const rawColor = record.color;
    let color: HexColor | null;
    if (rawColor === null || rawColor === undefined) {
      color = null;
    } else if (typeof rawColor === "string") {
      color = migrateMemoColor(rawColor) ?? null;
    } else {
      return DEFAULT_LAST_MEMO_STYLE;
    }
    const rawOpacity = record.opacity;
    if (typeof rawOpacity !== "number" || !Number.isFinite(rawOpacity)) return DEFAULT_LAST_MEMO_STYLE;
    const rawEffect = record.effect;
    if (!isMemoEffect(rawEffect)) return DEFAULT_LAST_MEMO_STYLE;
    return {
      color,
      opacity: clampMemoOpacity(rawOpacity),
      effect: rawEffect,
    };
  } catch {
    return DEFAULT_LAST_MEMO_STYLE;
  }
}

export function writeLastMemoStyle(style: LastMemoStyle): void {
  try {
    const payload: LastMemoStyle = {
      color: style.color === null ? null : (migrateMemoColor(style.color) ?? null),
      opacity: clampMemoOpacity(style.opacity),
      effect: isMemoEffect(style.effect) ? style.effect : DEFAULT_MEMO_EFFECT,
    };
    localStorage.setItem(MEMO_LAST_STORAGE_KEY, JSON.stringify(payload));
  } catch {}
}
