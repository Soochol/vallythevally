import type { KstDate } from "../../api/generated/KstDate";
import type { PatternAlignment } from "../../api/generated/PatternAlignment";
import type { PatternBar } from "../../api/generated/PatternBar";
import type { PatternBarPosition } from "../../api/generated/PatternBarPosition";
import type { PatternCandleDirection } from "../../api/generated/PatternCandleDirection";
import type { PatternMatchItem } from "../../api/generated/PatternMatchItem";
import type { PatternReferenceSummary } from "../../api/generated/PatternReferenceSummary";
import type { PatternSlope } from "../../api/generated/PatternSlope";
import type { SavedMiniBar } from "../../api/generated/SavedMiniBar";
import type { SimilarWindowFilters } from "../../api/generated/SimilarWindowFilters";

export type CaseKey = `${string}@${KstDate}`;

export const DEFAULT_SIMILAR_FILTERS: SimilarWindowFilters = Object.freeze({
  align: true,
  pos: false,
  dtw: false,
  vol: "off",
  slope: "off",
  slope60: false,
  barPosition: false,
  dir: "all",
  period: "all",
  scope: "all",
});

export function caseKeyOf(code: string, end: KstDate): CaseKey {
  return `${code}@${end}`;
}

export function countNonDefaultDetailFilters(filters: SimilarWindowFilters): number {
  let count = 0;
  if (filters.vol !== DEFAULT_SIMILAR_FILTERS.vol) count += 1;
  if (filters.slope !== DEFAULT_SIMILAR_FILTERS.slope) count += 1;
  if (filters.slope60 !== DEFAULT_SIMILAR_FILTERS.slope60) count += 1;
  if (filters.barPosition !== DEFAULT_SIMILAR_FILTERS.barPosition) count += 1;
  if (filters.dir !== DEFAULT_SIMILAR_FILTERS.dir) count += 1;
  if (filters.period !== DEFAULT_SIMILAR_FILTERS.period) count += 1;
  if (filters.scope !== DEFAULT_SIMILAR_FILTERS.scope) count += 1;
  return count;
}

export function alignmentLabel(alignment: PatternAlignment): string {
  switch (alignment) {
    case "full_bullish":
      return "정배열 5>20>60";
    case "short_bullish":
      return "단기 정배열 5>20";
    case "converging":
      return "이평 수렴";
    case "bearish":
      return "역배열 5<20<60";
    case "mixed":
      return "혼조";
  }
}

export function alignmentShortLabel(alignment: PatternAlignment): string {
  switch (alignment) {
    case "full_bullish":
      return "정배열";
    case "short_bullish":
      return "단기 정배열";
    case "converging":
      return "이평 수렴";
    case "bearish":
      return "역배열";
    case "mixed":
      return "혼조";
  }
}

export function positionLabel(position: PatternBarPosition): string {
  switch (position) {
    case "support60":
      return "60선 지지";
    case "cross20":
      return "20선 돌파";
    case "support20":
      return "20선 지지";
    case "cross5":
      return "5선 돌파";
    case "above5":
      return "종가 5·20선 위";
    case "between5_and20":
      return "5~20선 사이";
    case "between20_and60":
      return "20~60선 사이";
    case "below60":
      return "60선 아래";
  }
}

export function slope20Label(slope: PatternSlope): string {
  switch (slope) {
    case "up":
      return "20선 ↗";
    case "flat":
      return "20선 →";
    case "down":
      return "20선 ↘";
  }
}

function maEventForBar(bar: PatternBar, atr: number): string | null {
  const tol = atr * 0.25;
  if (bar.ma20 !== null) {
    if (bar.open <= bar.ma20 && bar.close > bar.ma20) return "20선 돌파";
    if (bar.low <= bar.ma20 + tol && bar.close >= bar.ma20 && bar.open >= bar.ma20 - tol) return "20선 지지";
  }
  if (bar.ma5 !== null) {
    if (bar.open <= bar.ma5 && bar.close > bar.ma5) return "5선 돌파";
    if (bar.low <= bar.ma5 + tol && bar.close >= bar.ma5 && bar.open >= bar.ma5 - tol) return "5선 지지";
  }
  if (bar.ma60 !== null) {
    if (bar.low <= bar.ma60 + tol && bar.close >= bar.ma60) return "60선 지지";
  }
  return null;
}

export function clampCoreIndex(raw: number, length: number): number {
  if (length <= 0 || !Number.isFinite(raw)) return 0;
  return Math.max(0, Math.min(length - 1, Math.trunc(raw)));
}

export function describeBar(bar: PatternBar, prevClose: number | null): string {
  const validAtr = bar.atr20 !== null && Number.isFinite(bar.atr20) && bar.atr20 > 0 ? bar.atr20 : null;
  const rawSpan = Number.isFinite(bar.high - bar.low) ? Math.abs(bar.high - bar.low) : 0;
  const fallbackClose = Number.isFinite(bar.close) ? Math.abs(bar.close) * 0.015 : 1;
  const atr = validAtr ?? Math.max(rawSpan, fallbackClose, 1);
  const parts: string[] = [];
  if (prevClose !== null && Number.isFinite(prevClose) && Number.isFinite(bar.open)) {
    const gap = (bar.open - prevClose) / atr;
    if (gap >= 0.45) parts.push("갭상승");
    else if (gap <= -0.45) parts.push("갭하락");
  }
  const maEvent = maEventForBar(bar, atr);
  if (maEvent !== null) parts.push(maEvent);

  const body = bar.close - bar.open;
  const bodyRatio = Number.isFinite(body) ? Math.abs(body) / atr : 0;
  if (bodyRatio < 0.12) {
    parts.push("도지");
    return parts.join(" ");
  }
  if (bodyRatio >= 1.1) parts.push("장대");
  else if (bodyRatio <= 0.35) parts.push("짧은");
  parts.push(body > 0 ? "양봉" : "음봉");
  return parts.join(" ");
}

export function stripSizeModifier(phrase: string): string {
  return phrase.replace(/\b(장대|짧은)\s+/g, "").replace(/(장대|짧은)\s+/g, "").trim();
}

export function describeFlow(bars: readonly PatternBar[], coreStartIndex: number): string {
  if (bars.length === 0) return "";
  const start = clampCoreIndex(coreStartIndex, bars.length);
  const coreLen = bars.length - start;
  const tailCount = Math.min(3, coreLen);
  const startOffset = start + coreLen - tailCount;
  const phrases: string[] = [];
  for (let i = startOffset; i < bars.length; i += 1) {
    const bar = bars[i];
    if (!bar) continue;
    const prev = i > 0 ? bars[i - 1] ?? null : null;
    phrases.push(describeBar(bar, prev ? prev.close : null));
  }
  return phrases.join(" → ");
}

export function lastBarLabelOf(bars: readonly PatternBar[]): string | null {
  if (bars.length === 0) return null;
  const last = bars[bars.length - 1];
  if (!last) return null;
  const prev = bars.length >= 2 ? bars[bars.length - 2] ?? null : null;
  return describeBar(last, prev ? prev.close : null);
}

function directionGlyph(dir: PatternCandleDirection): string {
  if (dir === "up") return "▲";
  if (dir === "down") return "▼";
  return "―";
}

export function directionArrows(ref: PatternReferenceSummary): string {
  return ref.features.map((f) => directionGlyph(f.dir)).join("");
}

export function buildOneLineReason(
  ref: PatternReferenceSummary,
  match: PatternMatchItem,
  filters: SimilarWindowFilters,
  overrideMatchLastBar?: string | null,
): string {
  const pieces: string[] = [];
  const refLast = lastBarLabelOf(ref.bars);
  const matchLast = overrideMatchLastBar !== undefined ? overrideMatchLastBar : lastBarLabelOf(match.bars);

  if (refLast && matchLast && stripSizeModifier(refLast) === stripSizeModifier(matchLast)) {
    pieces.push(`마지막 봉 ${matchLast}까지 같음`);
  } else {
    const candidates: readonly [string, number][] = [
      ["몸통 크기", match.components.body],
      ["꼬리 길이", match.components.tail],
      ["시가 갭", match.components.gap],
    ];
    const valid = candidates.filter((item) => Number.isFinite(item[1]));
    if (valid.length > 0) {
      let best = valid[0]!;
      for (const item of valid) {
        if (item[1] > best[1]) best = item;
      }
      pieces.push(`${best[0]} ${Math.round(best[1])}% 일치`);
    }
  }

  if (match.dirMismatches === 0 && ref.features.length > 0) {
    pieces.push(`${directionArrows(ref)} 순서 그대로`);
  } else if (filters.align && match.frame.alignment === ref.frame.alignment) {
    pieces.push(`둘 다 ${alignmentShortLabel(match.frame.alignment)}`);
  } else if (match.dtwShift > 0) {
    pieces.push(`${match.dtwShift}봉 신축`);
  }

  return pieces.slice(0, 2).join(" · ");
}

export function buildFactChips(
  ref: PatternReferenceSummary,
  match: PatternMatchItem,
  filters: SimilarWindowFilters,
  overrideMatchLastBar?: string | null,
): string[] {
  const chips: string[] = [];
  const lastLabel = overrideMatchLastBar !== undefined ? overrideMatchLastBar : lastBarLabelOf(match.bars);
  if (lastLabel) chips.push(`마지막 봉 · ${lastLabel}`);
  if (filters.align && match.frame.alignment === ref.frame.alignment) {
    chips.push(`✓ ${alignmentShortLabel(match.frame.alignment)}`);
  }
  if (match.dirMismatches === 0) {
    chips.push("✓ 봉 방향 모두 같음");
  }
  if (match.dtwShift > 0) {
    chips.push(`시간 신축 ±${match.dtwShift}봉`);
  }
  chips.push("같은 ATR 눈금");
  return chips;
}

export interface RelaxationOption {
  readonly id: string;
  readonly label: string;
  readonly patch: Partial<SimilarWindowFilters>;
}

export function relaxationActions(filters: SimilarWindowFilters): RelaxationOption[] {
  const actions: RelaxationOption[] = [];
  if (filters.dir === "all") {
    actions.push({ id: "dir-most", label: "봉 방향 80% 이상으로", patch: { dir: "most" } });
  } else if (filters.dir === "most") {
    actions.push({ id: "dir-any", label: "봉 방향 상관없음으로", patch: { dir: "any" } });
  }
  if (filters.align) {
    actions.push({ id: "align-off", label: "이평 배열 조건 끄기", patch: { align: false } });
  }
  if (!filters.dtw) {
    actions.push({ id: "dtw-on", label: "시간 신축 켜기", patch: { dtw: true } });
  }
  if (filters.pos) {
    actions.push({ id: "pos-off", label: "이평선 위치 조건 끄기", patch: { pos: false } });
  }
  if (filters.scope !== "all") {
    actions.push({ id: "scope-all", label: "전 종목으로", patch: { scope: "all" } });
  }
  if (filters.period !== "all") {
    actions.push({ id: "period-all", label: "전체 기간으로", patch: { period: "all" } });
  }
  if (filters.vol !== "off") {
    actions.push({ id: "vol-off", label: "거래량 조건 끄기", patch: { vol: "off" } });
  }
  if (filters.slope !== "off") {
    actions.push({ id: "slope-off", label: "20선 기울기 끄기", patch: { slope: "off" } });
  }
  if (filters.slope60) {
    actions.push({ id: "slope60-off", label: "60선 기울기 끄기", patch: { slope60: false } });
  }
  if (filters.barPosition) {
    actions.push({ id: "barpos-off", label: "끝 봉 위치 끄기", patch: { barPosition: false } });
  }
  return actions.slice(0, 4);
}

export function toMiniBars(bars: readonly PatternBar[], coreStartIndex: number): SavedMiniBar[] {
  if (bars.length === 0) return [];
  const start = clampCoreIndex(coreStartIndex, bars.length);
  const anchorBar = bars[start]!;
  const anchor = Number.isFinite(anchorBar.open) ? anchorBar.open : 0;
  const atrSum = bars.reduce((acc, b) => {
    const v = b.atr20 !== null && Number.isFinite(b.atr20) && b.atr20 > 0 ? b.atr20 : Math.max(Math.abs(b.high - b.low), 1);
    return acc + (Number.isFinite(v) ? v : 1);
  }, 0);
  const atr = atrSum / bars.length || 1;
  const round2 = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : 0);
  return bars.map((b) => ({
    o: round2((b.open - anchor) / atr),
    h: round2((b.high - anchor) / atr),
    l: round2((b.low - anchor) / atr),
    c: round2((b.close - anchor) / atr),
  }));
}

export function formatDateRange(start: KstDate | null, end: KstDate | null): string {
  if (!start || !end) return "";
  const sy = start.slice(0, 4);
  const ey = end.slice(0, 4);
  const sm = start.slice(5, 7);
  const sd = start.slice(8, 10);
  const em = end.slice(5, 7);
  const ed = end.slice(8, 10);
  if (sy === ey) return `${sy}.${sm}.${sd} – ${em}.${ed}`;
  return `${sy}.${sm}.${sd} – ${ey}.${em}.${ed}`;
}

export function formatCompactRange(start: KstDate, end: KstDate): string {
  const sy = start.slice(0, 4);
  const ey = end.slice(0, 4);
  const sm = start.slice(5, 7);
  const sd = start.slice(8, 10);
  const em = end.slice(5, 7);
  const ed = end.slice(8, 10);
  if (sy === ey) return `${sy} ${sm}.${sd}–${em}.${ed}`;
  return `${sy}.${sm}.${sd}–${ey}.${em}.${ed}`;
}

export function formatShortDate(date: KstDate): string {
  return `${Number(date.slice(5, 7))}월 ${Number(date.slice(8, 10))}일`;
}

export function defaultPatternName(ref: PatternReferenceSummary): string {
  const stock = ref.name ?? ref.code ?? "패턴";
  const last = lastBarLabelOf(ref.bars);
  const raw = last ? `${stock} ${ref.barCount}봉 · ${last}` : `${stock} ${ref.barCount}봉`;
  return raw.slice(0, 40).trim();
}

export function suggestedTagsOf(ref: PatternReferenceSummary): string[] {
  const tags = new Set<string>();
  tags.add(alignmentShortLabel(ref.frame.alignment));
  const pos = positionLabel(ref.frame.position);
  if (pos.length <= 16) tags.add(pos);
  const last = lastBarLabelOf(ref.bars);
  if (last?.includes("갭하락")) tags.add("갭하락");
  if (last?.includes("갭상승")) tags.add("갭상승");
  if (last?.includes("20선 지지")) tags.add("20선 지지");
  if (last?.includes("5선 돌파")) tags.add("5선 돌파");
  return [...tags].slice(0, 5);
}

export function filtersSummaryText(filters: SimilarWindowFilters): string {
  const parts: string[] = [];
  if (filters.align) parts.push("배열");
  if (filters.pos) parts.push("이평위치");
  if (filters.dtw) parts.push("DTW");
  if (filters.vol !== "off") parts.push(filters.vol === "spike" ? "거래량급증" : "거래량");
  if (filters.slope === "same") parts.push("20선기울기");
  if (filters.slope60) parts.push("60선기울기");
  if (filters.barPosition) parts.push("끝봉위치");
  if (filters.dir === "all") parts.push("방향일치");
  return parts.length > 0 ? parts.join("·") : "자유";
}
