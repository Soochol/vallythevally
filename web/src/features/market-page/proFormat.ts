import type { MarketOverviewBrokerBook } from "../../api/generated/MarketOverviewBrokerBook";
import type { MarketOverviewDisclosureCategory } from "../../api/generated/MarketOverviewDisclosureCategory";
import type { MarketOverviewDisclosureItem } from "../../api/generated/MarketOverviewDisclosureItem";
import type { MarketOverviewRrgPoint } from "../../api/generated/MarketOverviewRrgPoint";
import type { MarketOverviewRrgQuadrant } from "../../api/generated/MarketOverviewRrgQuadrant";
import type { MarketOverviewRrgSeries } from "../../api/generated/MarketOverviewRrgSeries";
import type { MarketOverviewSessionWindow } from "../../api/generated/MarketOverviewSessionWindow";
import type { MarketOverviewSessionWindowId } from "../../api/generated/MarketOverviewSessionWindowId";
import { MINUS } from "../../lib/format";

const whole = new Intl.NumberFormat("ko-KR", { maximumFractionDigits: 0 });
const oneDecimal = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const twoDecimals = new Intl.NumberFormat("ko-KR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export interface RrgBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface Point2D {
  x: number;
  y: number;
}

export const RRG_QUADRANT_LABEL: Record<MarketOverviewRrgQuadrant, { ko: string; en: string }> = {
  leading: { ko: "주도", en: "Leading" },
  weakening: { ko: "약화", en: "Weakening" },
  lagging: { ko: "소외", en: "Lagging" },
  improving: { ko: "개선", en: "Improving" },
};

export const rrgQuadrantLabel = (quadrant: MarketOverviewRrgQuadrant): string => RRG_QUADRANT_LABEL[quadrant].ko;

export const rrgQuadrantCaption = (quadrant: MarketOverviewRrgQuadrant): string =>
  `${RRG_QUADRANT_LABEL[quadrant].ko} (${RRG_QUADRANT_LABEL[quadrant].en})`;

export const formatRrgIndex = (value: number): string => twoDecimals.format(value);

export function computeRrgBounds(seriesList: readonly MarketOverviewRrgSeries[], minHalfSpan = 1.5): RrgBounds {
  let maxDx = minHalfSpan;
  let maxDy = minHalfSpan;
  for (const series of seriesList) {
    for (const point of series.points) {
      if (Number.isFinite(point.rsRatio)) maxDx = Math.max(maxDx, Math.abs(point.rsRatio - 100));
      if (Number.isFinite(point.rsMomentum)) maxDy = Math.max(maxDy, Math.abs(point.rsMomentum - 100));
    }
  }
  const padX = maxDx * 1.18;
  const padY = maxDy * 1.18;
  return {
    minX: 100 - padX,
    maxX: 100 + padX,
    minY: 100 - padY,
    maxY: 100 + padY,
  };
}

export function projectRrgPoint(
  point: Pick<MarketOverviewRrgPoint, "rsRatio" | "rsMomentum">,
  bounds: RrgBounds,
  width: number,
  height: number,
  pad: number,
): Point2D {
  const innerW = Math.max(1, width - pad * 2);
  const innerH = Math.max(1, height - pad * 2);
  const spanX = Math.max(1e-6, bounds.maxX - bounds.minX);
  const spanY = Math.max(1e-6, bounds.maxY - bounds.minY);
  const ratioX = (point.rsRatio - bounds.minX) / spanX;
  const ratioY = (bounds.maxY - point.rsMomentum) / spanY;
  return {
    x: pad + Math.min(1, Math.max(0, ratioX)) * innerW,
    y: pad + Math.min(1, Math.max(0, ratioY)) * innerH,
  };
}

export interface RrgTrailSegment {
  from: Point2D;
  to: Point2D;
  age: number;
}

export function rrgTrailSegments(points: readonly Point2D[]): RrgTrailSegment[] {
  if (points.length < 2) return [];
  const pairs: { from: Point2D; to: Point2D }[] = [];
  for (let idx = 0; idx < points.length - 1; idx += 1) {
    const from = points[idx]!;
    const to = points[idx + 1]!;
    if (Math.hypot(to.x - from.x, to.y - from.y) > 0.5) {
      pairs.push({ from, to });
    }
  }
  const count = pairs.length;
  return pairs.map((pair, idx) => ({
    from: pair.from,
    to: pair.to,
    age: (idx + 1) / count,
  }));
}

export function rrgArrowPolygon(
  points: readonly Point2D[],
  length = 12,
  halfWidth = 5.5,
  advanceRatio = 0.45,
): string {
  if (points.length < 2) return "";
  const head = points.at(-1)!;
  let anchor = points.at(-2)!;
  for (let idx = points.length - 2; idx >= 0; idx -= 1) {
    const candidate = points[idx]!;
    if (Math.hypot(head.x - candidate.x, head.y - candidate.y) > 0.5) {
      anchor = candidate;
      break;
    }
  }
  const dx = head.x - anchor.x;
  const dy = head.y - anchor.y;
  const dist = Math.hypot(dx, dy);
  if (dist <= 0.5) return "";
  const ux = dx / dist;
  const uy = dy / dist;
  const tipX = head.x + ux * length * advanceRatio;
  const tipY = head.y + uy * length * advanceRatio;
  const baseX = tipX - ux * length;
  const baseY = tipY - uy * length;
  const px = -uy * halfWidth;
  const py = ux * halfWidth;
  return `${tipX.toFixed(1)},${tipY.toFixed(1)} ${(baseX + px).toFixed(1)},${(baseY + py).toFixed(1)} ${(baseX - px).toFixed(1)},${(baseY - py).toFixed(1)}`;
}

export const SESSION_SUBJECTS = [
  { key: "foreignDeltaEok", id: "foreign", label: "외국인" },
  { key: "institutionDeltaEok", id: "institution", label: "기관" },
  { key: "individualDeltaEok", id: "individual", label: "개인" },
  { key: "programDeltaEok", id: "program", label: "프로그램" },
] as const;

export type SessionSubjectKey = (typeof SESSION_SUBJECTS)[number]["key"];

export function sessionMaxAbsEok(windows: readonly MarketOverviewSessionWindow[]): number {
  let maxAbs = 0;
  for (const window of windows) {
    for (const subject of SESSION_SUBJECTS) {
      const value = Math.abs(window[subject.key]);
      if (Number.isFinite(value) && value > maxAbs) maxAbs = value;
    }
  }
  return maxAbs > 0 ? maxAbs : 1;
}

export function sessionBarPercent(deltaEok: number, maxAbs: number): number {
  if (!Number.isFinite(deltaEok) || maxAbs <= 0) return 0;
  const raw = (Math.abs(deltaEok) / maxAbs) * 100;
  return Math.min(100, Math.max(deltaEok === 0 ? 0 : 4, raw));
}

export const SESSION_FUTURES_SUBJECTS = [
  { key: "foreignDeltaEok", id: "foreign", label: "선물·외" },
] as const;

export type SessionFuturesSubjectKey = (typeof SESSION_FUTURES_SUBJECTS)[number]["key"];

export function sessionFuturesMaxAbsEok(windows: readonly MarketOverviewSessionWindow[]): number {
  let maxAbs = 0;
  for (const window of windows) {
    const futures = window.futures;
    if (futures === undefined || !futures.traded) continue;
    for (const subject of SESSION_FUTURES_SUBJECTS) {
      const value = Math.abs(futures[subject.key]);
      if (Number.isFinite(value) && value > maxAbs) maxAbs = value;
    }
  }
  return maxAbs > 0 ? maxAbs : 1;
}

export function sessionFuturesWindowNote(id: MarketOverviewSessionWindowId): string {
  if (id === "nxtPre") return "선물 08:45–";
  if (id === "krxClose") return "선물 ~16:10";
  return "";
}

export function orderbookPressureOf(
  book: Pick<MarketOverviewBrokerBook, "totalBidRemaining" | "totalAskRemaining" | "buyPressurePct">,
): { buyPct: number; sellPct: number } {
  if (book.totalBidRemaining <= 0 && book.totalAskRemaining <= 0) {
    return { buyPct: 0, sellPct: 0 };
  }
  const buyPct = Math.min(100, Math.max(0, Number.isFinite(book.buyPressurePct) ? book.buyPressurePct : 0));
  const sellPct = Math.round((100 - buyPct) * 10) / 10;
  return { buyPct, sellPct };
}

export function formatShares(shares: number): string {
  const abs = Math.abs(shares);
  const sign = shares < 0 ? MINUS : "";
  if (abs >= 100_000_000) return `${sign}${oneDecimal.format(abs / 100_000_000)}억주`;
  if (abs >= 10_000) return `${sign}${oneDecimal.format(abs / 10_000)}만주`;
  return `${sign}${whole.format(abs)}주`;
}

export const signedShares = (shares: number): string => (shares > 0 ? "+" : "") + formatShares(shares);

export type DisclosureFilter = "all" | MarketOverviewDisclosureCategory;

export const DISCLOSURE_FILTERS = [
  { id: "all", label: "전체" },
  { id: "contract", label: "수주·계약" },
  { id: "shareholder", label: "주주환원" },
  { id: "earnings", label: "실적" },
  { id: "capital", label: "증자·CB" },
] as const satisfies readonly { id: DisclosureFilter; label: string }[];

export const DISCLOSURE_CATEGORY_LABEL: Record<MarketOverviewDisclosureCategory, string> = {
  contract: "수주·계약",
  shareholder: "주주환원",
  earnings: "실적",
  capital: "증자·CB",
};

export const disclosureCategoryLabel = (category: MarketOverviewDisclosureCategory): string =>
  DISCLOSURE_CATEGORY_LABEL[category];

export function disclosureCountFor(
  items: readonly MarketOverviewDisclosureItem[],
  filter: DisclosureFilter,
): number {
  if (filter === "all") return items.length;
  return items.reduce((sum, item) => (item.category === filter ? sum + 1 : sum), 0);
}

export function filterDisclosures(
  items: readonly MarketOverviewDisclosureItem[],
  filter: DisclosureFilter,
): MarketOverviewDisclosureItem[] {
  if (filter === "all") return [...items];
  return items.filter((item) => item.category === filter);
}

export interface DisclosureDay {
  receiptDate: string;
  items: MarketOverviewDisclosureItem[];
}

export function groupDisclosuresByDay(items: readonly MarketOverviewDisclosureItem[]): DisclosureDay[] {
  const days = new Map<string, MarketOverviewDisclosureItem[]>();
  for (const item of items) {
    const day = days.get(item.receiptDate);
    if (day === undefined) days.set(item.receiptDate, [item]);
    else day.push(item);
  }
  return [...days].map(([receiptDate, dayItems]) => ({ receiptDate, items: dayItems }));
}

export function formatReceiptDay(receiptDate: string, todayIso: string): string {
  if (!/^\d{8}$/.test(receiptDate)) return receiptDate;
  const today = todayIso.replaceAll("-", "");
  const year = receiptDate.slice(0, 4);
  const monthDay = `${receiptDate.slice(4, 6)}.${receiptDate.slice(6)}`;
  if (receiptDate === today) return `오늘 ${monthDay}`;
  return year === today.slice(0, 4) ? monthDay : `${year}.${monthDay}`;
}

const CORRECTION_PREFIX = "[기재정정]";

export function disclosureTitle(reportName: string): string {
  const name = reportName.trim();
  return name.startsWith(CORRECTION_PREFIX) ? `정정 · ${name.slice(CORRECTION_PREFIX.length).trim()}` : name;
}

export function dartReportUrl(receiptNo: string): string | null {
  return /^\d{14}$/.test(receiptNo) ? `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${receiptNo}` : null;
}
