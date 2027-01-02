// 숫자 표기(frontend.md §1.3). 음수 부호는 U+2212(−)다.
export const MINUS = "−";

const int = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });
const two = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export type Direction = "up" | "down" | "flat";

export function direction(x: number): Direction {
  return x > 0 ? "up" : x < 0 ? "down" : "flat";
}

function abs(x: number, isIndex: boolean): string {
  return isIndex ? two.format(Math.abs(x)) : int.format(Math.abs(Math.round(x)));
}

function sign(x: number): string {
  return x > 0 ? "+" : x < 0 ? MINUS : "";
}

/** 주식은 원 단위 정수(`85,400`), 지수는 소수 둘째 자리(`1,963.30`). */
export function formatPrice(p: number, isIndex: boolean): string {
  return (p < 0 ? MINUS : "") + abs(p, isIndex);
}

/** 변화량. 부호를 항상 붙인다(`+1,600`, `−500`). */
export function formatChange(chg: number, isIndex: boolean): string {
  const rounded = isIndex ? Math.round(chg * 100) / 100 : Math.round(chg);
  return sign(rounded) + abs(rounded, isIndex);
}

/** 등락률. `+1.86%`, `−0.58%`. */
export function formatPercent(pct: number): string {
  const rounded = Math.round(pct * 100) / 100;
  return sign(rounded) + two.format(Math.abs(rounded)) + "%";
}

export function formatUnsignedPercent(pct: number): string {
  return two.format(Math.abs(Math.round(pct * 100) / 100)) + "%";
}

/** 거래량. `33만`, `25.6억`. 만 아래는 그대로. */
export function formatVolume(v: number): string {
  const man = Math.round(v / 1e4);
  if (man >= 10_000) return formatEokScale(v);
  if (Math.round(v) >= 1e4) return int.format(man) + "만";
  return int.format(v);
}

export function formatDecimal(x: number): string {
  const rounded = Math.round(x * 100) / 100;
  return (rounded < 0 ? MINUS : "") + two.format(Math.abs(rounded));
}

export const formatSignedVolume = (value: number): string => `${value < 0 ? MINUS : ""}${formatVolume(Math.abs(value))}`;

export const formatPlain = (value: number): string => (Number.isInteger(value) ? formatPrice(value, false) : formatDecimal(value));

const HUGE_STORED = 1e6;
const GROUPED_STORED = 1000;

export function formatStoredNumber(value: number): string {
  const size = Math.abs(value);
  if (size >= HUGE_STORED) return formatSignedVolume(value);
  return size >= GROUPED_STORED ? formatPrice(value, false) : formatPlain(value);
}

const one = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

const WON_PER_EOK = 1e8;
const WON_PER_JO = 1e12;
const WON_PER_MAN = 1e4;
const WON_PER_MILLION = 1e6;

export function formatEokScale(absWon: number): string {
  const tenthsOfEok = Math.round(absWon / (WON_PER_EOK / 10));
  if (tenthsOfEok < 1000) return `${one.format(tenthsOfEok / 10)}억`;
  const eok = Math.round(absWon / WON_PER_EOK);
  if (eok < EOK_PER_JO) return `${int.format(eok)}억`;
  const tenthsOfJo = Math.round(absWon / (WON_PER_JO / 10));
  if (tenthsOfJo < 1000) return `${one.format(tenthsOfJo / 10)}조`;
  return `${int.format(Math.round(absWon / WON_PER_JO))}조`;
}

export type KrwCompactMode = "full" | "short";

const MAN_PER_MILLION_WON = 100;
const MAN_PER_EOK = 10_000;
const EOK_PER_JO = 10_000;

export function formatKrwCompact(millionWon: number, mode: KrwCompactMode): string {
  const man = Math.round(Math.abs(millionWon) * MAN_PER_MILLION_WON);
  if (man === 0) return "0";
  return (millionWon < 0 ? MINUS : "") + unsignedKrwCompact(man, mode);
}

function unsignedKrwCompact(man: number, mode: KrwCompactMode): string {
  if (man < MAN_PER_EOK) return `${int.format(man)}만`;
  const eok = Math.round(man / MAN_PER_EOK);
  if (mode === "full" && eok >= EOK_PER_JO) {
    const jo = Math.floor(eok / EOK_PER_JO);
    const restEok = eok % EOK_PER_JO;
    return restEok === 0 ? `${int.format(jo)}조` : `${int.format(jo)}조 ${int.format(restEok)}억`;
  }
  return formatEokScale(man * WON_PER_MAN);
}

export function formatMillionWonCompact(millionWon: number): string {
  const absVal = Math.abs(millionWon);
  const rounded = Math.round(absVal);
  if (rounded >= 100) return formatEokScale(absVal * WON_PER_MILLION);
  return rounded === 0 ? "0" : `${int.format(rounded)}백만`;
}

export function formatSignedMillionWonCompact(millionWon: number): string {
  const rounded = Math.round(millionWon);
  if (rounded === 0) return "0";
  const prefix = rounded > 0 ? "+" : MINUS;
  return `${prefix}${formatMillionWonCompact(rounded)}`;
}

export function formatEokAmount(won: number, options?: { readonly signed?: boolean }): string {
  const rounded = Math.round(won);
  if (rounded === 0) return "0";
  const prefix = options?.signed ? (rounded > 0 ? "+" : MINUS) : rounded < 0 ? MINUS : "";
  const absVal = Math.abs(rounded);
  if (absVal >= 1e4) {
    const man = Math.round(absVal / 1e4);
    if (man < 10_000) return `${prefix}${int.format(man)}만`;
    return `${prefix}${formatEokScale(absVal)}`;
  }
  return `${prefix}${int.format(absVal)}원`;
}

const wholeNumber = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });

export const formatShares = (shares: number): string => `${wholeNumber.format(shares)}주`;

export const formatWon = (won: number): string => `${wholeNumber.format(won)}원`;

const oneDecimalNumber = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function formatSignedNumber(value: number, digits: 0 | 1): string {
  const format = digits === 0 ? wholeNumber : oneDecimalNumber;
  const magnitude = format.format(Math.abs(value));
  if (!Number.isFinite(value) || Number(magnitude.replaceAll(",", "")) === 0) return magnitude;
  return `${value > 0 ? "+" : MINUS}${magnitude}`;
}
