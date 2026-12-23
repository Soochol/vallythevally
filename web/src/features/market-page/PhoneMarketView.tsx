import { useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { useServerCalendarStore } from "../../api/serverMode";
import { assessDataAge } from "../../lib/dataAge";
import { describeMarketDay, tradingHoursForTime } from "../../lib/marketSession";
import { formatKstClock } from "../../lib/time";
import { useMarketIndex } from "../../session/marketOverview";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useServerMarketClosed } from "../../stores/marketClosed";
import { HeatmapIcon, InvestorsIcon, RankingIcon } from "../../ui/icons";
import { EmptyState } from "../overlay/State";
import { PhoneBottomBar, type PhoneBottomBarItems } from "../phone-shell/PhoneBottomBar";
import { PhoneBottomSheet } from "../phone-shell/PhoneBottomSheet";
import { usePhoneShellChrome } from "../phone-shell/phoneChromeContext";
import { PhoneShellHeader } from "../phone-shell/PhoneShellHeader";
import { usePhoneShellStore } from "../phone-shell/phoneState";
import type { PhoneMarketTabId } from "../phone-shell/routes";
import { linkUserText } from "../status/linkText";
import { useOverviewOn } from "../status/marketFeed";
import { useServerTime } from "../status/useServerTime";
import { openSystemSettings } from "../system-settings/open";
import { canUseUnit, FLOW_PERIODS, FLOW_UNIT_LABEL, FLOW_UNITS, PERIOD_LABEL, type FlowPeriod, type FlowUnit } from "./flowPeriod";
import { resolveFreshness, resolveMarketFreshness, type ResolvedFreshness } from "./marketFreshness";
import { applyMarketUrlPatch, parseMarketUrlState, type MarketUrlPatch } from "./marketUrlState";
import type { MarketView } from "./marketSections";
import { PhoneMarketBreadthTab } from "./PhoneMarketBreadthTab";
import { PhoneMarketFlowTab } from "./PhoneMarketFlowTab";
import { PhoneMarketRotationTab } from "./PhoneMarketRotationTab";
import { useTopSelection } from "./topSelection";
import "./phoneMarket.css";

export const PHONE_MARKET_BOTTOM_ITEMS: PhoneBottomBarItems<PhoneMarketTabId> = [
  { id: "flow", label: "수급", icon: <InvestorsIcon size={18} /> },
  { id: "rotation", label: "업종 · 테마", icon: <HeatmapIcon size={18} /> },
  { id: "breadth", label: "등락 · 공시", icon: <RankingIcon size={18} /> },
];

function PhoneMarketStatus({
  resolved,
  connected,
}: {
  readonly resolved: ResolvedFreshness;
  readonly connected: boolean;
}) {
  const nowSec = useServerTime();
  const serverClosed = useServerMarketClosed();
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);

  if (!connected) return null;

  const hours = tradingHoursForTime(nowSec, tradingHours);
  const { view } = resolveMarketFreshness(resolved, nowSec, serverClosed, hours);

  if (view.kind === "empty") {
    if (!view.failed) return null;
    return (
      <span className="phone-header-status" data-testid="phone-market-status">
        <i className="phone-header-status-dot" data-tone="warn" aria-hidden="true" />
        <span>받지 못함</span>
      </span>
    );
  }

  if (view.kind === "closed") {
    const day = describeMarketDay(nowSec, serverClosed, hours);
    return (
      <span className="phone-header-status" data-testid="phone-market-status">
        <i className="phone-header-status-dot" data-tone="closed" aria-hidden="true" />
        <span>{day.closedToday ? "휴장" : "장 마감"}</span>
      </span>
    );
  }

  const age = assessDataAge(view.receivedAt, nowSec, "marketOverview", true);
  if (age.stale) {
    return (
      <span className="phone-header-status" data-testid="phone-market-status">
        <i className="phone-header-status-dot" data-tone="warn" aria-hidden="true" />
        <span>지연</span>
      </span>
    );
  }

  const text =
    view.receivedAt !== null
      ? formatKstClock(view.receivedAt).slice(0, 5)
      : view.phase === "preMarket"
        ? "장전"
        : view.phase === "afterMarket"
          ? "장후"
          : "정규장";

  return (
    <span className="phone-header-status" data-testid="phone-market-status">
      <i className="phone-header-status-dot" aria-hidden="true" />
      <span>{text}</span>
    </span>
  );
}

function PhoneMarketPeriodSheet({
  open,
  period,
  unit,
  onSelectPeriod,
  onSelectUnit,
  onClose,
}: {
  readonly open: boolean;
  readonly period: FlowPeriod;
  readonly unit: FlowUnit;
  readonly onSelectPeriod: (next: FlowPeriod) => void;
  readonly onSelectUnit: (next: FlowUnit) => void;
  readonly onClose: () => void;
}) {
  return (
    <PhoneBottomSheet
      open={open}
      ariaLabel="수급 기간과 단위"
      title="기간 · 단위"
      testId="phone-market-period-sheet"
      onClose={onClose}
    >
      <div className="phone-mk-sheet-group">
        <span className="phone-mk-sheet-label">기간</span>
        <div className="phone-mk-sheet-grid" role="group" aria-label="기간 고르기">
          {FLOW_PERIODS.map((entry) => (
            <button
              key={entry}
              type="button"
              className="phone-mk-sheet-opt"
              aria-pressed={period === entry}
              onClick={() => onSelectPeriod(entry)}
            >
              {PERIOD_LABEL[entry]}
            </button>
          ))}
        </div>
      </div>

      <div className="phone-mk-sheet-group">
        <span className="phone-mk-sheet-label">단위</span>
        <div className="phone-mk-sheet-grid" role="group" aria-label="단위 고르기">
          {FLOW_UNITS.map((entry) => {
            const usable = canUseUnit(period, entry);
            return (
              <button
                key={entry}
                type="button"
                className="phone-mk-sheet-opt"
                aria-pressed={unit === entry}
                disabled={!usable}
                onClick={() => onSelectUnit(entry)}
              >
                {FLOW_UNIT_LABEL[entry]}
              </button>
            );
          })}
        </div>
      </div>
    </PhoneBottomSheet>
  );
}

const PHONE_TAB_OF_VIEW: Record<MarketView, PhoneMarketTabId> = {
  flow: "flow",
  ranking: "flow",
  time: "flow",
  investors: "flow",
  money: "flow",
  rotation: "rotation",
  breadth: "breadth",
  disclosures: "breadth",
  funds: "flow",
};

export function PhoneMarketView() {
  const chrome = usePhoneShellChrome();
  const [params, setParams] = useSearchParams();
  const storeTab = usePhoneShellStore((state) => state.marketTab);
  const setMarketTab = usePhoneShellStore((state) => state.setMarketTab);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [periodSheetOpen, setPeriodSheetOpen] = useState(false);

  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const indexOn = useOverviewOn("index");
  const indexEnabled = connected && indexOn;

  const { view, period, unit, rrg } = parseMarketUrlState(params);
  const urlView = view === null ? null : PHONE_TAB_OF_VIEW[view];
  const activeTab: PhoneMarketTabId = urlView ?? storeTab;
  const selection = useTopSelection();

  useEffect(() => {
    if (urlView !== null && urlView !== storeTab) {
      setMarketTab(urlView);
    }
  }, [urlView, storeTab, setMarketTab]);

  const change = useCallback(
    (patch: MarketUrlPatch) => {
      setParams((current) => applyMarketUrlPatch(current, patch), { replace: true });
    },
    [setParams],
  );

  const handleTabSelect = useCallback(
    (next: PhoneMarketTabId) => {
      setMarketTab(next);
      change({ view: next });
      scrollRef.current?.scrollTo({ top: 0 });
    },
    [setMarketTab, change],
  );

  const kospiQuery = useMarketIndex("kospi", { enabled: indexEnabled });
  const kosdaqQuery = useMarketIndex("kosdaq", { enabled: indexEnabled });
  const resolved = resolveFreshness(kospiQuery, kosdaqQuery);

  const noop = () => {};

  return (
    <div
      className="phone-shell-screen phone-mk-root"
      data-testid="phone-market-screen"
      data-market-tab={activeTab}
    >
      <PhoneShellHeader
        menuOpen={chrome?.menuOpen ?? false}
        menuButtonRef={chrome?.menuButtonRef}
        title="시장 종합"
        statusSlot={<PhoneMarketStatus resolved={resolved} connected={connected} />}
        onOpenMenu={chrome?.onOpenMenu ?? noop}
        onOpenHome={chrome?.onOpenHome ?? noop}
        onOpenSearch={chrome?.onOpenSearch ?? noop}
      />

      <div ref={scrollRef} className="phone-shell-scroll">
        {!connected ? (
          <div className="phone-mk-connect-wrap">
            <EmptyState title="시세 연결 전입니다" action="시스템 설정 열기" onAction={() => openSystemSettings("kiwoom")}>
              {link && <p>{linkUserText(link)}</p>}
            </EmptyState>
          </div>
        ) : (
          <div className="phone-mk-content mk-page">
            {activeTab === "flow" && (
              <PhoneMarketFlowTab
                period={period}
                unit={unit}
                selection={selection}
                onOpenPeriodSheet={() => setPeriodSheetOpen(true)}
                enabled={connected}
              />
            )}
            {activeTab === "rotation" && (
              <PhoneMarketRotationTab
                rrgMode={rrg}
                onRrgModeChange={(next) => change({ rrg: next })}
                enabled={connected}
              />
            )}
            {activeTab === "breadth" && <PhoneMarketBreadthTab enabled={connected} />}
          </div>
        )}
      </div>

      <PhoneBottomBar
        label="시장 종합 하단 메뉴"
        items={PHONE_MARKET_BOTTOM_ITEMS}
        activeId={activeTab}
        onSelect={handleTabSelect}
      />

      <PhoneMarketPeriodSheet
        open={periodSheetOpen}
        period={period}
        unit={unit}
        onSelectPeriod={(next) => change({ period: next })}
        onSelectUnit={(next) => change({ unit: next })}
        onClose={() => setPeriodSheetOpen(false)}
      />
    </div>
  );
}
