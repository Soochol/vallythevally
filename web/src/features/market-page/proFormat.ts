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

const CORRECTION_PREFIX = "[기재정정]";

export function disclosureTitle(reportName: string): string {
  const name = reportName.trim();
  return name.startsWith(CORRECTION_PREFIX) ? `정정 · ${name.slice(CORRECTION_PREFIX.length).trim()}` : name;
}

export function dartReportUrl(receiptNo: string): string | null {
  return /^\d{14}$/.test(receiptNo) ? `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${receiptNo}` : null;
}
