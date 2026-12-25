import type { MarketOverviewDisclosureCategory } from "../../api/generated/MarketOverviewDisclosureCategory";
import type { MarketOverviewDisclosureItem } from "../../api/generated/MarketOverviewDisclosureItem";
import type { MarketOverviewRrgPoint } from "../../api/generated/MarketOverviewRrgPoint";
import type { MarketOverviewRrgQuadrant } from "../../api/generated/MarketOverviewRrgQuadrant";
import type { MarketOverviewRrgSeries } from "../../api/generated/MarketOverviewRrgSeries";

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

export const RRG_QUADRANT_LABEL: Record<MarketOverviewRrgQuadrant, string> = {
  leading: "주도",
  weakening: "힘 빠지는 중",
  lagging: "소외",
  improving: "강해지는 중",
};

export const rrgQuadrantLabel = (quadrant: MarketOverviewRrgQuadrant): string => RRG_QUADRANT_LABEL[quadrant];

export const formatRrgIndex = (value: number): string => twoDecimals.format(value);

export function computeRrgBounds(
  visibleSeries: readonly MarketOverviewRrgSeries[],
  trailSeries: readonly MarketOverviewRrgSeries[] = visibleSeries,
  minPad = 0.25,
  padRatio = 0.08,
): RrgBounds {
  let minX = 100;
  let maxX = 100;
  let minY = 100;
  let maxY = 100;
  const include = (point: MarketOverviewRrgPoint | undefined) => {
    if (point === undefined) return;
    if (Number.isFinite(point.rsRatio)) {
      minX = Math.min(minX, point.rsRatio);
      maxX = Math.max(maxX, point.rsRatio);
    }
    if (Number.isFinite(point.rsMomentum)) {
      minY = Math.min(minY, point.rsMomentum);
      maxY = Math.max(maxY, point.rsMomentum);
    }
  };
  for (const series of visibleSeries) include(series.points.at(-1));
  for (const series of trailSeries) {
    for (const point of series.points) include(point);
  }
  const padX = Math.max(minPad, (maxX - minX) * padRatio);
  const padY = Math.max(minPad, (maxY - minY) * padRatio);
  return {
    minX: minX - padX,
    maxX: maxX + padX,
    minY: minY - padY,
    maxY: maxY + padY,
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

const CORRECTION_MARK = /^\[(?:기재정정|첨부정정)\]\s*/;

const SHORT_TITLES: readonly (readonly [RegExp, string])[] = [
  [/\s*\(자회사의 주요경영사항\)$/, " · 자회사"],
  [/^현금[ㆍ·]현물배당을위한주주명부폐쇄\(기준일\)결정/, "배당 기준일 결정"],
  [/^주주명부폐쇄기간또는기준일설정/, "기준일 설정"],
  [/^유동성공급계약의(체결|해지)/, "유동성공급계약 $1"],
  [/^연결재무제표기준영업실적등에대한전망/, "실적 전망(연결)"],
  [/^영업실적등에대한전망/, "실적 전망"],
  [/^주권매매거래정지기간변경.*$/, "거래정지 기간 변경"],
  [/^주권매매거래정지해제.*$/, "거래정지 해제"],
  [/^주권매매거래정지.*$/, "거래정지"],
  [/^전환사채\(해외전환사채포함\)발행후만기전사채취득/, "전환사채 만기 전 취득"],
  [/^유상증자또는주식관련사채등의청약결과/, "청약 결과"],
  [/^증권발행결과/, "증권 발행 결과"],
  [/^투자판단관련주요경영사항\s*\((.+)\)$/, "$1"],
  [/^주식(배당|소각)결정/, "주식 $1 결정"],
  [/^주요사항보고서\((.+)\)$/, "$1"],
  [/\((?:자율공시|공정공시)\)/g, ""],
  [/^단일판매[ㆍ·]공급계약\s*(체결|해지)/, "공급계약 $1"],
  [/^매출액또는손익구조.*변(?:경|동)$/, "매출·손익 큰 변동"],
  [/^연결재무제표기준영업\(잠정\)실적$/, "잠정 실적(연결)"],
  [/^영업\(잠정\)실적$/, "잠정 실적"],
  [/^현금[ㆍ·]현물배당\s*결정$/, "배당 결정"],
  [/^자기주식\s*(취득|처분|소각)/, "자사주 $1"],
  [/^(유상증자|무상증자|유무상증자|전환사채권발행|신주인수권부사채권발행|교환사채권발행)\s*결정$/, "$1 결정"],
  [/사채권발행/, "사채 발행"],
];

export const isCorrection = (reportName: string): boolean => CORRECTION_MARK.test(reportName.trim());

export const disclosureTitle = (reportName: string): string =>
  SHORT_TITLES.reduce((title, [pattern, short]) => title.replace(pattern, short).trim(), reportName.trim().replace(CORRECTION_MARK, "").trim());

export interface DisclosureEntry {
  readonly latest: MarketOverviewDisclosureItem;
  readonly title: string;
  readonly count: number;
}

export function mergeSameDisclosures(items: readonly MarketOverviewDisclosureItem[]): DisclosureEntry[] {
  const entries = new Map<string, DisclosureEntry>();
  for (const item of items) {
    const title = disclosureTitle(item.reportName);
    const key = `${item.code} ${title}`;
    const known = entries.get(key);
    entries.set(key, known === undefined ? { latest: item, title, count: 1 } : { ...known, count: known.count + 1 });
  }
  return [...entries.values()];
}

export function dartReportUrl(receiptNo: string): string | null {
  return /^\d{14}$/.test(receiptNo) ? `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${receiptNo}` : null;
}
