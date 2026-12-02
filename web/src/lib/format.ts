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

/** 거래량. `33만`, `25.64억`. 만 아래는 그대로. */
export function formatVolume(v: number): string {
  if (v >= 1e8) return two.format(v / 1e8) + "억";
  if (v >= 1e4) return int.format(Math.round(v / 1e4)) + "만";
  return int.format(v);
}

export function formatDecimal(x: number): string {
  const rounded = Math.round(x * 100) / 100;
  return (rounded < 0 ? MINUS : "") + two.format(Math.abs(rounded));
}

const one = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export type KrwCompactMode = "full" | "short";

const MAN_PER_MILLION_WON = 100;
const MAN_PER_EOK = 10_000;
const EOK_PER_JO = 10_000;
const MAN_PER_JO = MAN_PER_EOK * EOK_PER_JO;

export function formatKrwCompact(millionWon: number, mode: KrwCompactMode): string {
  const man = Math.round(Math.abs(millionWon) * MAN_PER_MILLION_WON);
  if (man === 0) return "0";
  return (millionWon < 0 ? MINUS : "") + unsignedKrwCompact(man, mode);
}

function unsignedKrwCompact(man: number, mode: KrwCompactMode): string {
  if (man < MAN_PER_EOK) return `${int.format(man)}만`;
  const tenthsOfEok = Math.round((man * 10) / MAN_PER_EOK);
  if (tenthsOfEok < 100) return `${one.format(tenthsOfEok / 10)}억`;
  const eok = Math.round(man / MAN_PER_EOK);
  if (eok < EOK_PER_JO) return `${int.format(eok)}억`;
  if (mode === "full") {
    const jo = Math.floor(eok / EOK_PER_JO);
    const restEok = eok % EOK_PER_JO;
    return restEok === 0 ? `${int.format(jo)}조` : `${int.format(jo)}조 ${int.format(restEok)}억`;
  }
  const tenthsOfJo = Math.round((man * 10) / MAN_PER_JO);
  if (tenthsOfJo < 100) return `${one.format(tenthsOfJo / 10)}조`;
  return `${int.format(Math.round(man / MAN_PER_JO))}조`;
}

export function formatMillionWonCompact(millionWon: number): string {
  const absVal = Math.abs(millionWon);
  if (absVal >= 1_000_000) return `${one.format(absVal / 1_000_000)}조`;
  if (absVal >= 100) {
    const eok = absVal / 100;
    return `${eok >= 100 ? int.format(Math.round(eok)) : one.format(eok)}억`;
  }
  return `${int.format(Math.round(absVal))}백만`;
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
  if (absVal >= 1e12) {
    const jo = absVal / 1e12;
    return `${prefix}${Math.round(jo * 100) >= 10_000 ? int.format(Math.round(jo)) : two.format(jo)}조`;
  }
  if (absVal >= 1e8) {
    const eok = absVal / 1e8;
    if (eok >= 100) {
      const wholeEok = Math.round(eok);
      if (wholeEok >= 10_000) return `${prefix}${two.format(wholeEok / 10_000)}조`;
      return `${prefix}${int.format(wholeEok)}억`;
    }
    if (Math.round(eok * 100) >= 10_000) return `${prefix}100억`;
    return `${prefix}${two.format(eok)}억`;
  }
  if (absVal >= 1e4) {
    const man = Math.round(absVal / 1e4);
    if (man >= 10_000) return `${prefix}1.00억`;
    return `${prefix}${int.format(man)}만`;
  }
  return `${prefix}${int.format(absVal)}원`;
}
