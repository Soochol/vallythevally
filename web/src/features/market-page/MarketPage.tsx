import { useCallback, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { MarketOverviewPhase } from "../../api/generated/MarketOverviewPhase";
import { useServerCalendarStore } from "../../api/serverMode";
import { kstIsoDate } from "../../lib/kst";
import { DEFAULT_TRADING_HOURS, describeMarketDay, SESSION_LABEL, type MarketSession, type TradingHours, tradingHoursForTime } from "../../lib/marketSession";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useMarketIndex } from "../../session/marketOverview";
import { useFeedLink } from "../../stores/kiwoomLink";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { EmptyState } from "../overlay/State";
import type { FreshnessClock, FreshnessState } from "../pages/Freshness";
import { PageFrame } from "../pages/PageFrame";
import { linkUserText } from "../status/linkText";
import { useOverviewOn } from "../status/marketFeed";
import { openSystemSettings } from "../system-settings/open";
import { BreadthSection } from "./BreadthSection";
import { DisclosuresSection } from "./DisclosuresSection";
import { InvestorsSection } from "./InvestorsSection";
import { MarketBar } from "./MarketBar";
import { PhoneMarketView } from "./PhoneMarketView";
import { RiverSection } from "./river/RiverSection";
import { SectorsSection } from "./SectorsSection";
import { TopSection } from "./TopSection";
import { TurnoverCreditSection } from "./TurnoverCreditSection";
import { formatSnapshotDayLabel } from "./derivedFormat";
import { applyMarketUrlPatch, parseMarketUrlState, type MarketUrlPatch } from "./marketUrlState";
import { scrollBehavior, scrollToView, useInitialScroll, useScrollSpy } from "./useMarketScroll";
import { useTopSelection } from "./topSelection";
import type { MarketView } from "./marketSections";
import "./marketPage.css";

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

function buildMarketFreshness(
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

function DesktopMarketPage() {
  const [params, setParams] = useSearchParams();
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const indexOn = useOverviewOn("index");
  const indexEnabled = connected && indexOn;
  const { view, period, unit, rrg } = parseMarketUrlState(params);
  const selection = useTopSelection();
  const barRef = useRef<HTMLDivElement>(null);
  const cardsRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);

  const change = useCallback(
    (patch: MarketUrlPatch) => {
      setParams((current) => applyMarketUrlPatch(current, patch), { replace: true });
    },
    [setParams],
  );

  const [rotationPin, setRotationPin] = useState<string | null>(null);
  const picker = {
    period,
    unit,
    onPeriodChange: (next: typeof period) => change({ period: next }),
    onUnitChange: (next: typeof unit) => change({ unit: next }),
  };
  const [chosenView, setChosenView] = useState<MarketView | null>(view);
  const pickSector = (code: string) => {
    setRotationPin(code);
    change({ rrg: "sectors" });
    setChosenView("rotation");
    scrollToView("rotation", scrollBehavior());
  };

  const forgetChosenView = useCallback(() => setChosenView(null), []);
  const spy = useScrollSpy(barRef, cardsRef, chosenView, forgetChosenView, connected);
  useInitialScroll(view, connected, contentRef);
  const selectView = useCallback(
    (next: MarketView) => {
      setChosenView(next);
      scrollToView(next, scrollBehavior());
      change({ view: next });
    },
    [change],
  );

  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const kospiQuery = useMarketIndex("kospi", { enabled: indexEnabled });
  const kosdaqQuery = useMarketIndex("kosdaq", { enabled: indexEnabled });
  const resolved = resolveFreshness(kospiQuery, kosdaqQuery);

  return (
    <PageFrame title="시장 종합" freshness={connected ? (nowSec, serverClosed) => buildMarketFreshness(resolved, nowSec, serverClosed, tradingHoursForTime(nowSec, tradingHours)) : undefined}>
      {!connected ? (
        <div className="mk-before-connect">
          <EmptyState title="시세 연결 전입니다" action="시스템 설정 열기" onAction={() => openSystemSettings("kiwoom")}>
            {link && <p>{linkUserText(link)}</p>}
          </EmptyState>
        </div>
      ) : (
        <div className="mk-page" ref={contentRef}>
          <MarketBar
            barRef={barRef}
            active={spy.active}
            summaryShown={spy.summaryShown}
            onSelect={selectView}
            enabled={connected}
          />
          <div className="page-sections">
            <RiverSection marketsRef={cardsRef} onPickSector={pickSector} enabled={connected} />
            <TopSection selection={selection} picker={picker} enabled={connected} />
            <InvestorsSection selection={selection} period={period} enabled={connected} />
            <SectorsSection
              rrgMode={rrg}
              onRrgModeChange={(next) => change({ rrg: next })}
              pin={{ pinned: rotationPin, onPin: setRotationPin }}
              onPickSector={pickSector}
              enabled={connected}
            />
            <BreadthSection enabled={connected} />
            <TurnoverCreditSection picker={picker} enabled={connected} />
            <DisclosuresSection enabled={connected} />
          </div>
        </div>
      )}
    </PageFrame>
  );
}

export function MarketPage() {
  const desktop = useMediaQuery(DESKTOP_QUERY);
  if (!desktop) {
    return <PhoneMarketView />;
  }
  return <DesktopMarketPage />;
}
