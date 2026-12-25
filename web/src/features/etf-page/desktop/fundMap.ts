import type { EtfMap } from "../../../api/generated/EtfMap";
import type { EtfMapFund } from "../../../api/generated/EtfMapFund";

const MAX_HEIGHT = 660;
const SMALLEST_LABEL = 11;
const LARGEST_LABEL = 14;
const NARROW_LETTER = 0.62;
const LABEL_WIDTH_PER_RADIUS = 1.72;
export const SHOWN_OVERLAP_BPS = 2_500;

const BRAND = /^(KODEX|TIGER|RISE|HANARO|KoAct|TIMEFOLIO|TIME|ACE|SOL|PLUS|MIDAS|UNICORN|마이티|에셋플러스|TRUSTON|BNK|WON|DS|IBK|HK|1Q|더제이|파워|FOCUS|DAISHIN\d*|KIWOOM|KCGI) /;

export const shortFundName = (name: string): string => name.replace(BRAND, "").replace(/액티브$/, "").trim() || name;

export interface MapCircle {
  readonly fund: EtfMapFund;
  readonly left: number;
  readonly top: number;
  readonly radius: number;
}

export interface MapPlan {
  readonly height: number;
  readonly circles: readonly MapCircle[];
}

export function planMap(map: EtfMap, width: number): MapPlan | null {
  if (width <= 0 || map.width <= 0 || map.height <= 0) return null;
  const scale = Math.min(width / map.width, MAX_HEIGHT / map.height);
  const side = (width - map.width * scale) / 2;
  return { height: map.height * scale, circles: map.funds.map((fund) => ({ fund, left: side + fund.x * scale, top: fund.y * scale, radius: fund.radius * scale })) };
}

export function labelSize(label: string, radius: number): number | null {
  const longestWord = Math.max(...label.split(" ").map((word) => [...word].reduce((width, letter) => width + (letter.charCodeAt(0) > 255 ? 1 : NARROW_LETTER), 0)));
  const size = Math.min(LARGEST_LABEL, (radius * LABEL_WIDTH_PER_RADIUS) / longestWord);
  return size >= SMALLEST_LABEL ? size : null;
}
