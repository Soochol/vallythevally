import { useCallback, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import type { RankingRow } from "../../api/generated/RankingRow";
import { useMarketSessionSeconds } from "../../api/serverClock";
import { useServerCalendarStore } from "../../api/serverMode";
import { tradingHoursForTime } from "../../lib/marketSession";
import { useMarketIndex } from "../../session/marketOverview";
import { useAccountStore } from "../../stores/account";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useServerMarketClosed } from "../../stores/marketClosed";
import { useSelectionStore } from "../../stores/selection";
import { BreadthSection } from "../market-page/BreadthSection";
import { CalendarSection } from "../market-page/calendar/CalendarSection";
import { DisclosuresSection } from "../market-page/DisclosuresSection";
import { InvestorsSection } from "../market-page/InvestorsSection";
import { MarketOutline } from "../market-page/outline/MarketOutline";
import { buildMarketFreshness, closedBasisDayOf, resolveFreshness } from "../market-page/marketFreshness";
import { applyMarketUrlPatch, type MarketUrlPatch, parseMarketUrlState } from "../market-page/marketUrlState";
import { PageBasisDayProvider } from "../market-page/pageBasisDay";
import { RiverSection } from "../market-page/river/RiverSection";
import { SectorsSection } from "../market-page/SectorsSection";
import { TopSection } from "../market-page/TopSection";
import { useTopSelection } from "../market-page/topSelection";
import { TurnoverCreditSection } from "../market-page/TurnoverCreditSection";
import { useInView } from "../market-page/useInView";
import { scrollBehavior, scrollToView, useInitialScroll, useScrolledPast } from "../market-page/useMarketScroll";
import { EmptyState } from "../overlay/State";
import type { FreshnessSource } from "../pages/Freshness";
import { PageFrame } from "../pages/PageFrame";
import { useSendSymbol } from "../pages/sendSymbol";
import { RANK_UNLISTED_TEXT } from "../phone-rank/rankModel";
import { linkUserText } from "../status/linkText";
import { useOverviewOn } from "../status/marketFeed";
import { openSystemSettings } from "../system-settings/open";
import { HomeCommunity } from "./HomeCommunity";
import { HomeFunds } from "./HomeFunds";
import { HomeLead } from "./HomeLead";
import { HomeLegal } from "./HomeLegal";
import { HomeMoveReasons } from "./HomeMoveReasons";
import { HomeRankingBoard } from "./HomeRankingBoard";
import { HomeThemes } from "./HomeThemes";
import { HomeWorkspacePreview } from "./HomeWorkspacePreview";
import { TopbarIndex } from "./TopbarIndex";
import { useHomeStocks } from "./useHomeStocks";
import "../market-page/marketPage.css";
import "./homePage.css";

function HomeSections({ signedOut, freshness }: { readonly signedOut: boolean; readonly freshness: FreshnessSource }) {
  const [params, setParams] = useSearchParams();
  const { view, period, unit, rrg } = parseMarketUrlState(params);
  const selection = useTopSelection();
  const leadRef = useRef<HTMLElement>(null);
  const marketsRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const sectionsRef = useRef<HTMLDivElement>(null);
  const rankingRef = useRef<HTMLElement>(null);
  const breadthRef = useRef<HTMLElement>(null);
  const rankingInView = useInView(rankingRef);
  const breadthInView = useInView(breadthRef);
  const stocks = useHomeStocks(rankingInView || breadthInView);
  const sendSymbol = useSendSymbol();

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
  const pickSector = (code: string) => {
    setRotationPin(code);
    change({ rrg: "sectors" });
    scrollToView("rotation", scrollBehavior());
  };

  const indexPassed = useScrolledPast(marketsRef);
  useInitialScroll(view, true, contentRef);

  const onPickRow = useCallback(
    (row: RankingRow) => {
      if (!row.listed) {
        useSelectionStore.getState().showToast(RANK_UNLISTED_TEXT);
        return;
      }
      sendSymbol({ code: row.code, name: row.name });
    },
    [sendSymbol],
  );

  return (
    <div className="mk-page home-page" ref={contentRef} data-testid="logged-in-home">
      {signedOut && <HomeLead leadRef={leadRef} onLeave={() => scrollToView("flow", scrollBehavior())} />}
      <TopbarIndex shown={indexPassed} />
      <div className="page-sections" ref={sectionsRef}>
        <MarketOutline sectionsRef={sectionsRef} />
        <RiverSection key={signedOut ? "lead" : "plain"} marketsRef={marketsRef} freshness={freshness} leadRef={signedOut ? leadRef : undefined} onPickSector={pickSector} enabled />
        {!signedOut && (
          <>
            <TopSection selection={selection} picker={picker} enabled />
            <InvestorsSection selection={selection} period={period} enabled />
          </>
        )}
        <BreadthSection sectionRef={breadthRef} stocks={stocks} signedOut={signedOut} enabled />
        <SectorsSection
          rotationShown={!signedOut}
          rrgMode={rrg}
          onRrgModeChange={(next) => change({ rrg: next })}
          pin={{ pinned: rotationPin, onPin: setRotationPin }}
          onPickSector={pickSector}
          enabled
        />
        <HomeThemes board={stocks.themeBoard} stocks={stocks.byCode} signedIn={!signedOut} />
        <HomeRankingBoard sectionRef={rankingRef} stocks={stocks} onPickRow={onPickRow}>
          {!signedOut && <HomeMoveReasons onPickSymbol={sendSymbol} />}
        </HomeRankingBoard>
        {!signedOut && (
          <>
            <DisclosuresSection enabled />
            <TurnoverCreditSection picker={picker} enabled />
          </>
        )}
        <HomeFunds signedIn={!signedOut} onPickSymbol={sendSymbol} />
        <HomeCommunity />
        {signedOut && <HomeWorkspacePreview rows={stocks.tradeAmount.rows} onPickRow={onPickRow} />}
        <CalendarSection />
      </div>
      {signedOut && <HomeLegal />}
    </div>
  );
}

export function HomePage() {
  const signedOut = useAccountStore((s) => s.status?.state === "signed_out");
  const link = useFeedLink();
  const connected = link === null || link.state === "connected";
  const indexEnabled = useOverviewOn("index") && connected;
  const calendar = useServerCalendarStore();
  const { tradingHours } = calendar;
  const kospiQuery = useMarketIndex("kospi", { enabled: indexEnabled });
  const kosdaqQuery = useMarketIndex("kosdaq", { enabled: indexEnabled });
  const resolved = resolveFreshness(kospiQuery, kosdaqQuery);

  const nowSec = useMarketSessionSeconds(true, false);
  const basisDay = closedBasisDayOf(resolved, nowSec, useServerMarketClosed(), tradingHoursForTime(nowSec, tradingHours), calendar);

  const freshness: FreshnessSource = (nowSec, serverClosed) => buildMarketFreshness(resolved, nowSec, serverClosed, tradingHoursForTime(nowSec, tradingHours), calendar);

  return (
    <PageFrame title="시장" titleDisplay="sr-only">
      {connected ? (
        <PageBasisDayProvider value={basisDay}>
          <HomeSections signedOut={signedOut} freshness={freshness} />
        </PageBasisDayProvider>
      ) : (
        <div className="mk-before-connect" data-testid="logged-in-home">
          <EmptyState title="시세 연결 전입니다" action={signedOut ? undefined : "시스템 설정 열기"} onAction={signedOut ? undefined : () => openSystemSettings("kiwoom")}>
            {link && <p>{linkUserText(link)}</p>}
          </EmptyState>
        </div>
      )}
    </PageFrame>
  );
}
