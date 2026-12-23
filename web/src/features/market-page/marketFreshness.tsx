import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { MarketOverviewPhase } from "../../api/generated/MarketOverviewPhase";
import { kstIsoDate } from "../../lib/kst";
import { DEFAULT_TRADING_HOURS, describeMarketDay, type MarketSession, SESSION_LABEL, type TradingHours } from "../../lib/marketSession";
import { DataAgeNote } from "../data-age/DataAgeNote";
import type { FreshnessClock, FreshnessState } from "../pages/Freshness";
import { formatSnapshotDayLabel } from "./derivedFormat";

const WAIT_KEY = "market";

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

export function formatClosedFreshness(receivedAt: number | null, isHolidayOrWeekend: boolean): string {
  const prefix = isHolidayOrWeekend ? "휴장" : SESSION_LABEL.closed;
  const basis = receivedAt !== null ? formatSnapshotDayLabel(kstIsoDate(receivedAt)) : "마지막 거래일 기준";
  return `${prefix} · ${basis}`;
}

export type MarketFreshnessView =
  | { kind: "empty"; failed: boolean }
  | { kind: "closed"; text: string }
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
): { readonly view: MarketFreshnessView; readonly clock: FreshnessClock } {
  if (resolved.phase === null) {
    return {
      view: { kind: "empty", failed: resolved.failed },
      clock: { receivedAt: null, failed: resolved.failed },
    };
  }
  const day = describeMarketDay(nowSec, serverClosed, hours);
  if (!day.openNow || (resolved.phase === "closed" && serverClosed !== false)) {
    return {
      view: { kind: "closed", text: formatClosedFreshness(resolved.receivedAt, day.closedToday) },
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

export function resolveMarketFreshnessView(
  resolved: ResolvedFreshness,
  nowSec: number,
  serverClosed: boolean | undefined,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): MarketFreshnessView {
  return resolveMarketFreshness(resolved, nowSec, serverClosed, hours).view;
}

export function buildMarketFreshness(
  resolved: ResolvedFreshness,
  nowSec: number,
  serverClosed: boolean | undefined,
  hours: TradingHours = DEFAULT_TRADING_HOURS,
): FreshnessState {
  const { view, clock } = resolveMarketFreshness(resolved, nowSec, serverClosed, hours);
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
