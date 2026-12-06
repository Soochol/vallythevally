import { useCallback, useState } from "react";
import { useSearchParams } from "react-router";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { MarketOverviewPhase } from "../../api/generated/MarketOverviewPhase";
import type { MarketOverviewScope } from "../../api/generated/MarketOverviewScope";
import { MARKET_REFRESH_MS, useMarketIndex } from "../../api/marketOverview";
import { kstIsoDate } from "../../lib/kst";
import { isWeekendKst, marketSession, SESSION_LABEL } from "../../lib/marketSession";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { useFeedLink } from "../../stores/kiwoomLink";
import { DataAgeNote } from "../data-age/DataAgeNote";
import { Select } from "../menu/Select";
import { EmptyState } from "../overlay/State";
import { PageFrame } from "../pages/PageFrame";
import { linkUserText } from "../status/linkText";
import { useMarketClosedOverride, useMarketClosedToday } from "../status/marketClosed";
import { useOverviewOn } from "../status/marketFeed";
import { useServerTime } from "../status/useServerTime";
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
    failed: false,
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

export function weekendOpenDayOf(resolved: ResolvedFreshness): string | null {
  if (resolved.phase === null || resolved.phase === "closed" || resolved.receivedAt === null) return null;
  return isWeekendKst(resolved.receivedAt) ? kstIsoDate(resolved.receivedAt) : null;
}

export function resolveMarketFreshnessView(
  resolved: ResolvedFreshness,
  nowSec: number,
  closedToday: boolean,
  liveOverride: boolean | undefined,
): MarketFreshnessView {
  if (resolved.phase === null) return { kind: "empty", failed: resolved.failed };
  const weekendOpenDay = weekendOpenDayOf(resolved);
  const effectiveOverride =
    liveOverride !== undefined
      ? liveOverride
      : closedToday
        ? true
        : weekendOpenDay !== null && weekendOpenDay === kstIsoDate(nowSec)
          ? false
          : undefined;
  const clientSession = marketSession(nowSec, closedToday, effectiveOverride);
  if (clientSession === "closed") {
    const holidayOrWeekend = effectiveOverride === false ? false : closedToday || isWeekendKst(nowSec);
    return { kind: "closed", text: formatClosedFreshness(resolved.receivedAt, holidayOrWeekend) };
  }
  const phase: MarketOverviewPhase =
    resolved.phase !== "closed"
      ? resolved.phase
      : clientSession === "nxtAfter"
        ? "afterMarket"
        : clientSession === "preMarket" || clientSession === "openingAuction"
          ? "preMarket"
          : "regular";
  return { kind: "live", phase, sessionLabel: SESSION_LABEL[clientSession], receivedAt: resolved.receivedAt };
}

function MarketFreshness({ resolved }: { resolved: ResolvedFreshness }) {
  const nowSec = useServerTime("minute");
  const liveOverride = useMarketClosedOverride();
  const closedToday = useMarketClosedToday(nowSec);
  const view = resolveMarketFreshnessView(resolved, nowSec, closedToday, liveOverride);
  if (view.kind === "empty") return <span>{view.failed ? "받지 못함" : "자료를 기다립니다"}</span>;
  if (view.kind === "closed") return <span data-phase="closed">{view.text}</span>;
  return (
    <>
      <span data-phase={view.phase}>{view.sessionLabel}</span>
      <DataAgeNote recordedAt={view.receivedAt} cadence="marketOverview" live />
      <span>{MARKET_REFRESH_MS / 60_000}분마다 갱신</span>
    </>
  );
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
      freshness={connected ? <MarketFreshness resolved={resolved} /> : null}
      fresh={connected ? { receivedAt: resolved.receivedAt, weekendOpenDay: weekendOpenDayOf(resolved), failed: resolved.failed } : undefined}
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
