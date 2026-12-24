import { useCallback, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import type { RankingRow } from "../../api/generated/RankingRow";
import { useServerCalendarStore, useServerModeStore } from "../../api/serverMode";
import { DESKTOP_QUERY, useMediaQuery } from "../../lib/media";
import { tradingHoursForTime } from "../../lib/marketSession";
import { useMarketIndex } from "../../session/marketOverview";
import { useAccountStore } from "../../stores/account";
import { useFeedLink } from "../../stores/kiwoomLink";
import { useSelectionStore } from "../../stores/selection";
import { BreadthSection } from "../market-page/BreadthSection";
import { DisclosuresSection } from "../market-page/DisclosuresSection";
import { InvestorsSection } from "../market-page/InvestorsSection";
import { MarketBar } from "../market-page/MarketBar";
import { buildMarketFreshness, resolveFreshness } from "../market-page/marketFreshness";
import { marketNavFor, type MarketView } from "../market-page/marketSections";
import { applyMarketUrlPatch, type MarketUrlPatch, parseMarketUrlState } from "../market-page/marketUrlState";
import { RiverSection } from "../market-page/river/RiverSection";
import { SectorsSection } from "../market-page/SectorsSection";
import { TopSection } from "../market-page/TopSection";
import { useTopSelection } from "../market-page/topSelection";
import { TurnoverCreditSection } from "../market-page/TurnoverCreditSection";
import { useInView } from "../market-page/useInView";
import { scrollBehavior, scrollToView, useInitialScroll, useScrollSpy } from "../market-page/useMarketScroll";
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
import { useHomeStocks } from "./useHomeStocks";
import "../market-page/marketPage.css";
import "./homePage.css";

function HomeSections({ signedOut, freshness }: { readonly signedOut: boolean; readonly freshness: FreshnessSource }) {
  const [params, setParams] = useSearchParams();
  const { view, period, unit, rrg } = parseMarketUrlState(params);
  const selection = useTopSelection();
  const leadRef = useRef<HTMLElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const cardsRef = useRef<HTMLElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const rankingRef = useRef<HTMLElement>(null);
  const breadthRef = useRef<HTMLElement>(null);
  const rankingInView = useInView(rankingRef);
  const breadthInView = useInView(breadthRef);
  const stocks = useHomeStocks(rankingInView || breadthInView);
  const sendSymbol = useSendSymbol();
  const navigate = useNavigate();
  const desktop = useMediaQuery(DESKTOP_QUERY);
  const opensWorkspace = useServerModeStore((s) => s.visitorAccess !== "closed") && desktop;

  const change = useCallback(
    (patch: MarketUrlPatch) => {
      setParams((current) => applyMarketUrlPatch(current, patch), { replace: true });
    },
    [setParams],
  );

  const [rotationPin, setRotationPin] = useState<string | null>(null);
  const [chosenView, setChosenView] = useState<MarketView | null>(view);
  const picker = {
    period,
    unit,
    onPeriodChange: (next: typeof period) => change({ period: next }),
    onUnitChange: (next: typeof unit) => change({ unit: next }),
  };
  const pickSector = (code: string) => {
    setRotationPin(code);
    change({ rrg: "sectors" });
    setChosenView("rotation");
    scrollToView("rotation", scrollBehavior());
  };

  const forgetChosenView = useCallback(() => setChosenView(null), []);
  const spy = useScrollSpy(barRef, cardsRef, chosenView, forgetChosenView, true);
  useInitialScroll(view, true, contentRef);
  const selectView = useCallback(
    (next: MarketView) => {
      setChosenView(next);
      scrollToView(next, scrollBehavior());
      change({ view: next });
    },
    [change],
  );

  const onPickRow = useCallback(
    (row: RankingRow) => {
      if (!row.listed) {
        useSelectionStore.getState().showToast(RANK_UNLISTED_TEXT);
        return;
      }
      if (signedOut && opensWorkspace) navigate(`/chart?symbol=${encodeURIComponent(row.code)}`);
      else sendSymbol({ code: row.code, name: row.name });
    },
    [navigate, opensWorkspace, sendSymbol, signedOut],
  );

  return (
    <div className="mk-page home-page" ref={contentRef} data-testid="logged-in-home">
      {signedOut && <HomeLead leadRef={leadRef} onLeave={() => scrollToView("flow", scrollBehavior())} />}
      <MarketBar barRef={barRef} nav={marketNavFor(signedOut)} active={spy.active} summaryShown={spy.summaryShown} onSelect={selectView} freshness={freshness} enabled />
      <div className="page-sections">
        <RiverSection key={signedOut ? "lead" : "plain"} marketsRef={cardsRef} leadRef={signedOut ? leadRef : undefined} onPickSector={pickSector} enabled />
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
        <HomeThemes board={stocks.themeBoard} stocks={stocks.byCode} />
        <HomeRankingBoard sectionRef={rankingRef} stocks={stocks} onPickRow={onPickRow}>
          {!signedOut && <HomeMoveReasons onPickSymbol={sendSymbol} />}
        </HomeRankingBoard>
        {!signedOut && (
          <>
            <DisclosuresSection enabled />
            <TurnoverCreditSection picker={picker} enabled />
          </>
        )}
        <HomeFunds whalesShown={!signedOut} onPickSymbol={sendSymbol} />
        <HomeCommunity />
        {signedOut && <HomeWorkspacePreview rows={stocks.tradeAmount.rows} onPickRow={onPickRow} />}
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
  const tradingHours = useServerCalendarStore((state) => state.tradingHours);
  const kospiQuery = useMarketIndex("kospi", { enabled: indexEnabled });
  const kosdaqQuery = useMarketIndex("kosdaq", { enabled: indexEnabled });
  const resolved = resolveFreshness(kospiQuery, kosdaqQuery);

  const freshness: FreshnessSource = (nowSec, serverClosed) => buildMarketFreshness(resolved, nowSec, serverClosed, tradingHoursForTime(nowSec, tradingHours));

  return (
    <PageFrame title="시장" titleDisplay="sr-only">
      {connected ? (
        <HomeSections signedOut={signedOut} freshness={freshness} />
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
