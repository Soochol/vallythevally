import type { Venue } from "../../api/generated/Venue";
import { isVenue } from "../../lib/venue";
import { isDensity, LADDER_ROW_HEIGHT_BY_DENSITY, type Density } from "../../persist/density";

export { LADDER_ROW_HEIGHT_BY_DENSITY };

export const AMOUNT_PRESET_COUNT = 4;
export const MAX_PRESET_AMOUNT_MAN = 999_999;
export const AMOUNT_UNIT_WON = 10_000;
export const ORDER_ROUTES = [{ value: "combined", label: "SOR" }, { value: "krx", label: "KRX" }, { value: "nxt", label: "NXT" }] as const;
export const routeLabel = (venue: Venue): string => ORDER_ROUTES.find((route) => route.value === venue)!.label;
export const PRESET_MODES = [{ value: "amount", label: "금액" }, { value: "buy", label: "매수" }, { value: "sell", label: "매도" }] as const;
export type PresetMode = (typeof PRESET_MODES)[number]["value"];
const isPresetMode = (value: unknown): value is PresetMode => value === "amount" || value === "buy" || value === "sell";
export type LadderSpacing = "auto" | Density;
export const LADDER_SPACING_MODES = [{ value: "auto", label: "목록 밀도 따름" }, { value: "fixed", label: "따로 고정" }] as const;
export type LadderSpacingMode = (typeof LADDER_SPACING_MODES)[number]["value"];
export const ladderSpacingMode = (spacing: LadderSpacing): LadderSpacingMode => (spacing === "auto" ? "auto" : "fixed");
export const ORDER_SETTINGS_VERSION = 2;
const DEFAULT_SPACING_BEFORE_AUTO: Density = "normal";
const parseLadderSpacing = (value: unknown, version: unknown): LadderSpacing => {
  if (value === "auto" || value === "system") return "auto";
  const savedBeforeVersioning = version === undefined;
  if (savedBeforeVersioning && value === DEFAULT_SPACING_BEFORE_AUTO) return "auto";
  if (isDensity(value)) return value;
  return DEFAULT_ORDER_SETTINGS.ladderDensity;
};
export const resolveLadderDensity = (spacing: LadderSpacing, density: Density): Density => (spacing === "auto" ? density : spacing);
export const LADDER_DENSITY_LABEL = "호가 간격";
export const ladderRowHeightPx = (density: Density): number => LADDER_ROW_HEIGHT_BY_DENSITY[density];
export const KEEP_LAST_ENTRY_LABEL = "마지막 주문 수량 유지";
export const ORDER_SOUND_LABEL = "주문 소리";
export const CONFIRM_ORDERS_LABEL = "주문 확인";
export const INCLUDE_MARGIN_IN_BUY_RATIO_LABEL = "비율 매수에 미수 포함";

export interface OrderSettings {
  readonly version: typeof ORDER_SETTINGS_VERSION;
  readonly amountPresets: readonly number[];
  readonly presetMode: PresetMode;
  readonly ladderDensity: LadderSpacing;
  readonly averageDot: boolean;
  readonly divider: boolean;
  readonly rate: boolean;
  readonly skipSpreadGap: boolean;
  readonly maskAccount: boolean;
  readonly keepLastEntry: boolean;
  readonly sound: boolean;
  readonly confirmOrders: boolean;
  readonly includeMarginInBuyRatio: boolean;
  readonly venue: Venue;
  readonly account: string | null;
}

export const DEFAULT_ORDER_SETTINGS: OrderSettings = { version: ORDER_SETTINGS_VERSION, amountPresets: [100, 500, 1_000, 5_000], presetMode: "amount", ladderDensity: "auto", averageDot: true, divider: true, rate: true, skipSpreadGap: false, maskAccount: true, keepLastEntry: true, sound: true, confirmOrders: false, includeMarginInBuyRatio: false, venue: "combined", account: null };

const isPreset = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x > 0 && x <= MAX_PRESET_AMOUNT_MAN;

export function parseOrderSettings(raw: unknown): OrderSettings {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return DEFAULT_ORDER_SETTINGS;
  const { version, amountPresets, presetMode, ladderDensity, averageDot, divider, rate, skipSpreadGap, maskAccount, keepLastEntry, sound, confirmOrders, includeMarginInBuyRatio, venue, account } = raw as Record<string, unknown>;
  const flag = (value: unknown, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
  return {
    version: ORDER_SETTINGS_VERSION,
    amountPresets: Array.isArray(amountPresets) && amountPresets.length === AMOUNT_PRESET_COUNT && amountPresets.every(isPreset) ? amountPresets : DEFAULT_ORDER_SETTINGS.amountPresets,
    presetMode: isPresetMode(presetMode) ? presetMode : DEFAULT_ORDER_SETTINGS.presetMode,
    ladderDensity: parseLadderSpacing(ladderDensity, version),
    averageDot: flag(averageDot, DEFAULT_ORDER_SETTINGS.averageDot),
    divider: flag(divider, DEFAULT_ORDER_SETTINGS.divider),
    rate: flag(rate, DEFAULT_ORDER_SETTINGS.rate),
    skipSpreadGap: flag(skipSpreadGap, DEFAULT_ORDER_SETTINGS.skipSpreadGap),
    maskAccount: flag(maskAccount, DEFAULT_ORDER_SETTINGS.maskAccount),
    keepLastEntry: flag(keepLastEntry, DEFAULT_ORDER_SETTINGS.keepLastEntry),
    sound: flag(sound, DEFAULT_ORDER_SETTINGS.sound),
    confirmOrders: flag(confirmOrders, DEFAULT_ORDER_SETTINGS.confirmOrders),
    includeMarginInBuyRatio: flag(includeMarginInBuyRatio, DEFAULT_ORDER_SETTINGS.includeMarginInBuyRatio),
    venue: typeof venue === "string" && isVenue(venue) ? venue : DEFAULT_ORDER_SETTINGS.venue,
    account: typeof account === "string" && account !== "" ? account : null,
  };
}

export function withAmountPreset(settings: OrderSettings, index: number, text: string): OrderSettings {
  const value = Number(text);
  if (text.trim() === "" || !isPreset(value) || index < 0 || index >= AMOUNT_PRESET_COUNT) return settings;
  return { ...settings, amountPresets: settings.amountPresets.map((preset, at) => (at === index ? value : preset)) };
}
