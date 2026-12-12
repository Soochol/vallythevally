import { useCallback, useState } from "react";
import { useSearchParams } from "react-router";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { MarketOverviewPhase } from "../../api/generated/MarketOverviewPhase";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import { MARKET_REFRESH_MS, useMarketIndex } from "../../session/marketOverview";
import { kstIsoDate } from "../../lib/kst";
import { describeMarketDay, SESSION_LABEL, type MarketSession } from "../../lib/marketSession";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useFeedLink } from "../../stores/kiwoomLink";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { Select } from "../menu/Select";
import { EmptyState } from "../overlay/State";
import type { FreshnessClock, FreshnessState } from "../pages/Freshness";
import { PageFrame } from "../pages/PageFrame";
import { linkUserText } from "../status/linkText";
import { useOverviewOn } from "../status/marketFeed";
import { openSystemSettings } from "../system-settings/open";
import { Segmented } from "../ui/Segmented";
import { BreadthXrayCard } from "./BreadthXrayCard";
import { BrokerBookCard } from "./BrokerBookCard";
import { DisclosureRadarCard } from "./DisclosureRadarCard";
import { FlowCard } from "./FlowCard";
import { IndexCard } from "./IndexCard";
import { MaThrustCard } from "./MaThrustCard";
import { MarketSection } from "./MarketSection";
import { PointAttributionCard } from "./PointAttributionCard";
import { RrgQuadrantCard, type RrgPinRequest } from "./RrgQuadrantCard";
import { SectionNav } from "./SectionNav";
import { SectorCard } from "./SectorCard";
import { SessionDnaCard } from "./SessionDnaCard";
import { StockTabs } from "./StockTabs";
import { TurnoverCard } from "./TurnoverCard";
import { formatSnapshotDayLabel } from "./derivedFormat";
import { MARKET_SECTIONS, type MarketSectionId } from "./marketSections";
import {
  activeMarketOf,
  applyMarketUrlPatch,
  parseMarketUrlState,
  PERIODS,
  SCOPES,
  type MarketUrlPatch,
} from "./marketUrlState";
import "./marketPage.css";

const [PULSE_SECTION, BREADTH_SECTION, FLOW_SECTION, ROTATION_SECTION, STOCKS_SECTION] = MARKET_SECTIONS;

export interface ResolvedFreshness {
  phase: MarketOverviewPhase | null;
  receivedAt: number | null;
  failed: boolean;
}

export function resolveFreshness(
  scope: MarketOverviewScope,
  kospi: { data: MarketOverviewIndexCard | undefined; isError: boolean },
  kosdaq: { data: MarketOverviewIndexCard | undefined; isError: boolean },
): ResolvedFreshness {
  const candidates = scope === "kospi" ? [kospi] : scope === "kosdaq" ? [kosdaq] : [kospi, kosdaq];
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
  | { kind: "live"; phase: MarketOverviewPhase; sessionLabel: string; receivedAt: number | null };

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
): { readonly view: MarketFreshnessView; readonly clock: FreshnessClock } {
  if (resolved.phase === null) {
    return {
      view: { kind: "empty", failed: resolved.failed },
      clock: { receivedAt: null, failed: resolved.failed },
    };
  }
  const day = describeMarketDay(nowSec, serverClosed);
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
      sessionLabel: day.sessionLabel,
      receivedAt: resolved.receivedAt,
    },
    clock: { receivedAt: resolved.receivedAt, live: true, failed: resolved.failed },
  };
}

export function resolveMarketFreshnessView(
  resolved: ResolvedFreshness,
  nowSec: number,
  serverClosed: boolean | undefined,
): MarketFreshnessView {
  return resolveMarketFreshness(resolved, nowSec, serverClosed).view;
}

function buildMarketFreshness(
  resolved: ResolvedFreshness,
  scope: MarketOverviewScope,
  nowSec: number,
  serverClosed: boolean | undefined,
): FreshnessState {
  const { view, clock } = resolveMarketFreshness(resolved, nowSec, serverClosed);
  if (view.kind === "empty") {
    return { clock, waitKey: scope, content: <span>{view.failed ? "받지 못함" : "자료를 기다립니다"}</span> };
  }
  if (view.kind === "closed") {
    return { clock, waitKey: scope, content: <span data-phase="closed">{view.text}</span> };
  }
  return {
    clock,
    waitKey: scope,
    content: (
      <>
        <span data-phase={view.phase}>{view.sessionLabel}</span>
        <DataAgeNote recordedAt={view.receivedAt} cadence="marketOverview" live />
        <span>{MARKET_REFRESH_MS / 60_000}분마다 갱신</span>
      </>
    ),
  };
}

const INITIAL_VISIBLE: Record<MarketSectionId, boolean> = {
  pulse: true,
  breadth: false,
  flow: false,
  rotation: false,
  stocks: false,
};

function scrollBehavior(): ScrollBehavior {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return "auto";
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth";
}

const SCOPE_OPTIONS = SCOPES.map((entry) => ({ value: entry.id, label: entry.label }));
const PERIOD_OPTIONS = PERIODS.map((id) => ({ value: id, label: `${id}일` }));

export function MarketPage() {
  const [params, setParams] = useSearchParams();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const indexOn = useOverviewOn("index");
  const indexEnabled = connected && indexOn;
  const { scope, period, tab, sector, rrg } = parseMarketUrlState(params);
  const activeMarket = activeMarketOf(scope);
  const [visibleSections, setVisibleSections] = useState<Record<MarketSectionId, boolean>>(INITIAL_VISIBLE);
  const [rrgPin, setRrgPin] = useState<RrgPinRequest | null>(null);

  const handleVisibleChange = useCallback((id: MarketSectionId, visible: boolean) => {
    setVisibleSections((current) => (current[id] === visible ? current : { ...current, [id]: visible }));
  }, []);

  const activeSection: MarketSectionId =
    MARKET_SECTIONS.find((section) => visibleSections[section.id])?.id ?? PULSE_SECTION.id;

  const scrollToSection = useCallback((id: MarketSectionId) => {
    const target = document.getElementById(id);
    if (target === null) return;
    target.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
  }, []);

  const change = useCallback(
    (patch: MarketUrlPatch) => {
      setParams((current) => applyMarketUrlPatch(current, patch), { replace: true });
    },
    [setParams],
  );

  const handleJumpRrg = useCallback(
    (code: string) => {
      change({ rrg: "sectors" });
      setRrgPin((current) => ({ code, seq: (current?.seq ?? 0) + 1 }));
      const target = document.querySelector<HTMLElement>('[data-card="rrg"]');
      target?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
    },
    [change],
  );

  const kospiQuery = useMarketIndex("kospi", { enabled: indexEnabled && scope !== "kosdaq" });
  const kosdaqQuery = useMarketIndex("kosdaq", { enabled: indexEnabled && scope !== "kospi" });
  const resolved = resolveFreshness(scope, kospiQuery, kosdaqQuery);

  return (
    <PageFrame
      title="시장 종합"
      freshness={
        connected
          ? (nowSec, serverClosed) => buildMarketFreshness(resolved, scope, nowSec, serverClosed)
          : undefined
      }
    >
      {!connected ? (
        <div className="mk-before-connect">
          <EmptyState title="시세 연결 전입니다" action="시스템 설정 열기" onAction={() => openSystemSettings("kiwoom")}>
            {link && <p>{linkUserText(link)}</p>}
          </EmptyState>
        </div>
      ) : (
        <div className="mk-page" data-scope={scope}>
          <div className="mk-bar">
            <SectionNav active={activeSection} onSelect={scrollToSection} />
            <div className="mk-controls">
              {desktop ? (
                <>
                  <Segmented
                    label="시장 범위"
                    mode="pressed"
                    value={scope}
                    options={SCOPE_OPTIONS}
                    onChange={(next) => change({ scope: next })}
                  />
                  <Segmented
                    label="기간"
                    mode="pressed"
                    value={period}
                    options={PERIOD_OPTIONS}
                    onChange={(next) => change({ period: next })}
                  />
                </>
              ) : (
                <>
                  <Select
                    label="시장 범위"
                    value={scope}
                    options={SCOPE_OPTIONS}
                    onChange={(next) => change({ scope: next })}
                    className="mk-phone-select"
                  />
                  <Select
                    label="기간"
                    value={period}
                    options={PERIOD_OPTIONS}
                    onChange={(next) => change({ period: next })}
                    className="mk-phone-select"
                  />
                </>
              )}
            </div>
          </div>

          <MarketSection section={PULSE_SECTION} alwaysInView onVisibleChange={handleVisibleChange}>
            <IndexCard scope={scope} onScopeChange={(next) => change({ scope: next })} enabled={connected} />
          </MarketSection>

          <MarketSection section={BREADTH_SECTION} onVisibleChange={handleVisibleChange}>
            {(inView) => (
              <>
                <BreadthXrayCard scope={scope} enabled={connected && inView} />
                <MaThrustCard scope={scope} enabled={connected && inView} />
                <PointAttributionCard scope={scope} enabled={connected && inView} />
                <TurnoverCard scope={scope} market={activeMarket} period={period} enabled={connected && inView} />
              </>
            )}
          </MarketSection>

          <MarketSection section={FLOW_SECTION} onVisibleChange={handleVisibleChange}>
            {(inView) => (
              <>
                <FlowCard scope={scope} market={activeMarket} period={period} onScopeChange={(next) => change({ scope: next })} enabled={connected && inView} />
                <SessionDnaCard scope={scope} enabled={connected && inView} />
                <BrokerBookCard scope={scope} enabled={connected && inView} />
              </>
            )}
          </MarketSection>

          <MarketSection section={ROTATION_SECTION} onVisibleChange={handleVisibleChange}>
            {(inView) => (
              <>
                <SectorCard
                  scope={scope}
                  market={activeMarket}
                  selectedSector={sector}
                  onSelectSector={(code) => change({ sector: code })}
                  onJumpRrg={handleJumpRrg}
                  enabled={connected && inView}
                />
                <RrgQuadrantCard
                  scope={scope}
                  mode={rrg}
                  onModeChange={(next) => change({ rrg: next })}
                  externalPin={rrgPin}
                  enabled={connected && inView}
                />
              </>
            )}
          </MarketSection>

          <MarketSection section={STOCKS_SECTION} onVisibleChange={handleVisibleChange}>
            {(inView) => (
              <>
                <StockTabs
                  scope={scope}
                  market={activeMarket}
                  tab={tab}
                  onTabChange={(next) => change({ tab: next })}
                  enabled={connected && inView}
                />
                <DisclosureRadarCard scope={scope} enabled={connected && inView} />
              </>
            )}
          </MarketSection>
        </div>
      )}
    </PageFrame>
  );
}
