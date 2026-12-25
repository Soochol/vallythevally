import type { KstDate } from "../../api/generated/KstDate";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { MarketOverviewPhase } from "../../api/generated/MarketOverviewPhase";
import { DEFAULT_TRADING_HOURS, describeMarketDay, lastSessionDayAt, type MarketSession, type NightCalendar, SESSION_LABEL, type TradingHours } from "../../lib/marketSession";
import { DataAgeNote } from "../data-age/DataAgeNote";
import type { FreshnessClock, FreshnessState } from "../pages/Freshness";
import { formatMonthDay } from "./derivedFormat";

const WAIT_KEY = "market";

export type ClosedDayCalendar = Pick<NightCalendar, "closedDays" | "openOverrides">;

const WEEKENDS_ONLY: ClosedDayCalendar = { closedDays: [], openOverrides: [] };

export interface ResolvedFreshness {
  phase: MarketOverviewPhase | null;
  receivedAt: number | null;
  failed: boolean;
}

export function resolveFreshness(
  kospi: { data: MarketOverviewIndexCard | undefined; isError: boolean },
  kosdaq: { data: MarketOverviewIndexCard | undefined; isError: boolean },
): ResolvedFreshness {
  const candidates = [kospi, kosdaq];
  const cards = candidates
    .map((entry) => entry.data)
    .filter((entry): entry is MarketOverviewIndexCard => entry !== undefined);
  if (cards.length === 0) {
    return {
      phase: null,
      receivedAt: null,
      failed: candidates.every((entry) => entry.isError),
    };
  }
  const latest = cards.reduce((best, current) => {
    const bestAt = best.context.receivedAt ?? Number.NEGATIVE_INFINITY;
    const currentAt = current.context.receivedAt ?? Number.NEGATIVE_INFINITY;
    return currentAt > bestAt ? current : best;
  });
  return {
    phase: latest.context.phase,
    receivedAt: latest.context.receivedAt,
    failed: candidates.every((entry) => entry.isError),
  };
}

export function formatClosedFreshness(basisDay: KstDate | null, isHolidayOrWeekend: boolean): string {
  const prefix = isHolidayOrWeekend ? "휴장" : SESSION_LABEL.closed;
  const basis = basisDay !== null ? `${formatMonthDay(basisDay)} 마감` : "마지막 거래일 기준";
  return `${prefix} · ${basis}`;
}

export type MarketFreshnessView =
  | { kind: "empty"; failed: boolean }
  | { kind: "closed"; text: string; basisDay: KstDate | null }
  | { kind: "live"; phase: MarketOverviewPhase; receivedAt: number | null };

function phaseOfSession(session: MarketSession): MarketOverviewPhase {
  switch (session) {
    case "closed":
      return "closed";
    case "preMarket":
    case "openingAuction":
      return "preMarket";
    case "regular":
    case "closingAuction":
      return "regular";
    case "nxtAfter":
      return "afterMarket";
  }
}

export function resolveMarketFreshness(
  resolved: ResolvedFreshness,
  nowSec: number,
  serverClosed: boolean | undefined,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
  calendar: ClosedDayCalendar = WEEKENDS_ONLY,
): { readonly view: MarketFreshnessView; readonly clock: FreshnessClock } {
  if (resolved.phase === null) {
    return {
      view: { kind: "empty", failed: resolved.failed },
      clock: { receivedAt: null, failed: resolved.failed },
    };
  }
  const day = describeMarketDay(nowSec, serverClosed, hours);
  if (!day.openNow || (resolved.phase === "closed" && serverClosed !== false)) {
    const basisDay = resolved.receivedAt === null ? null : lastSessionDayAt(resolved.receivedAt, nowSec, { ...calendar, marketClosedToday: serverClosed ?? null });
    return {
      view: { kind: "closed", text: formatClosedFreshness(basisDay, day.closedToday), basisDay },
      clock: { receivedAt: resolved.receivedAt, live: false, failed: day.openNow && resolved.failed },
    };
  }
  return {
    view: {
      kind: "live",
      phase: phaseOfSession(day.session),
      receivedAt: resolved.receivedAt,
    },
    clock: { receivedAt: resolved.receivedAt, live: true, failed: resolved.failed },
  };
}

export function closedBasisDayOf(
  resolved: ResolvedFreshness,
  nowSec: number,
  serverClosed: boolean | undefined,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
  calendar: ClosedDayCalendar = WEEKENDS_ONLY,
): KstDate | undefined {
  const { view } = resolveMarketFreshness(resolved, nowSec, serverClosed, hours, calendar);
  return view.kind === "closed" ? (view.basisDay ?? undefined) : undefined;
}

export function resolveMarketFreshnessView(
  resolved: ResolvedFreshness,
  nowSec: number,
  serverClosed: boolean | undefined,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
  calendar: ClosedDayCalendar = WEEKENDS_ONLY,
): MarketFreshnessView {
  return resolveMarketFreshness(resolved, nowSec, serverClosed, hours, calendar).view;
}

export function buildMarketFreshness(
  resolved: ResolvedFreshness,
  nowSec: number,
  serverClosed: boolean | undefined,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
  calendar: ClosedDayCalendar = WEEKENDS_ONLY,
): FreshnessState {
  const { view, clock } = resolveMarketFreshness(resolved, nowSec, serverClosed, hours, calendar);
  if (view.kind === "empty") {
    return { clock, waitKey: WAIT_KEY, content: <span>{view.failed ? "받지 못함" : "자료를 기다립니다"}</span> };
  }
  if (view.kind === "closed") {
    return { clock, waitKey: WAIT_KEY, content: <span data-phase="closed">{view.text}</span> };
  }
  return {
    clock,
    waitKey: WAIT_KEY,
    content: (
      <span data-phase={view.phase}>
        <DataAgeNote recordedAt={view.receivedAt} cadence="marketOverview" live />
      </span>
    ),
  };
}
