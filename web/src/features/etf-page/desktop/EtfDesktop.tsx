import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { useEtfFlows, useEtfFunds, useEtfLeverage, useEtfMoveScores } from "../../../api/etf";
import { formatKstClock } from "../../../lib/time";
import { useElementSize } from "../../heatmap-page/useElementSize";
import { ErrorState, Skeleton } from "../../overlay/State";
import { PageFrame } from "../../pages/PageFrame";
import { catalogFreshness, fundFreshness, type HoldingsFreshness } from "../holdingsFreshness";
import { BundleSection } from "./BundleSection";
import { type OverviewState, DEFAULT_OVERVIEW, fundParams, overviewParams, parseDesktopView } from "./desktopUrl";
import { dayText } from "./etfText";
import { FinderSection } from "./FinderSection";
import { FlowSection } from "./FlowSection";
import type { Figures, FundFigures } from "./fundSearch";
import { FundView } from "./FundView";
import { LeverageSection } from "./LeverageSection";
import { MapSection } from "./MapSection";
import { MoveScoreSection } from "./MoveScoreSection";
import { PremiumSection } from "./PremiumSection";
import { StockFlowSection } from "./StockFlowSection";
import { type FundActivity, fundActivityOf } from "./stockMoves";
import { useStockMoves } from "./useStockMoves";
import { WallSection } from "./WallSection";
import "./etfDesktop.css";

const EVERY_FUND = 1_000;
const PAGE_SKELETON_HEIGHT = 480;

interface OverviewReturn {
  readonly search: string;
}

function readReturn(state: unknown): OverviewReturn | null {
  if (typeof state !== "object" || state === null || !("overview" in state)) return null;
  return typeof state.overview === "string" ? { search: state.overview } : null;
}

interface CatalogFigures extends FundFigures {
  readonly flowDate: string | null;
  readonly aboveFlowsSettled: boolean;
}

function useFundFigures(): CatalogFigures {
  const moves = useStockMoves(5, "all");
  const wallPending = useStockMoves(5, "active").state === "pending";
  const scoresPending = useEtfMoveScores(1).isPending;
  const leveragePending = useEtfLeverage().isPending;
  const aboveFlowsSettled = !wallPending && !scoresPending && !leveragePending;
  const { data: flows, isError: flowsFailed, refetch: refetchFlows } = useEtfFlows(5, "all", "catalog", "amount", EVERY_FUND);
  return useMemo(() => {
    const activity: Figures<FundActivity> = moves.state === "ready" ? { state: "ready", byFund: fundActivityOf(moves.stocks) } : moves;
    const marketCapWon = ((): Figures<number> => {
      if (flows !== undefined) return { state: "ready", byFund: new Map(flows.rows.map((row) => [row.code, row.marketCapWon])) };
      return flowsFailed ? { state: "failed", retry: () => void refetchFlows() } : { state: "pending" };
    })();
    return { activity, activityDays: moves.state === "ready" ? moves.days : 5, marketCapWon, flowDate: flows?.toDate ?? null, aboveFlowsSettled };
  }, [moves, flows, flowsFailed, refetchFlows, aboveFlowsSettled]);
}

function DataDates({ holdings, flowDate }: { holdings: HoldingsFreshness; flowDate: string | null }) {
  const clock = holdings.updatedAt === null ? "" : ` ${formatKstClock(holdings.updatedAt)}`;
  const flow = flowDate === null ? "" : ` · 자금 ${dayText(flowDate)}`;
  const older = holdings.olderFunds === 0 ? {} : { title: `${holdings.olderFunds}개는 이전 구성`, "data-hover-tooltip": "" };
  return holdings.failed
    ? <span data-tone="failed" {...older}>갱신 실패 · 마지막 구성 {dayText(holdings.asOf)}{clock}{flow}</span>
    : <span {...older}>구성 {dayText(holdings.asOf)}{clock}{flow}</span>;
}

export function EtfDesktop() {
  const root = useRef<HTMLDivElement>(null);
  const { w: pageWidth } = useElementSize(root);
  const overviewScroll = useRef(0);
  const [pinnedFund, setPinnedFund] = useState<string | null>(null);
  const [everyFundShown, setEveryFundShown] = useState(false);
  const location = useLocation();
  const [params, setParams] = useSearchParams();
  const view = useMemo(() => parseDesktopView(params), [params]);
  const funds = useEtfFunds();
  const figures = useFundFigures();
  const list = funds.data?.funds ?? null;
  const fundCode = view.page === "fund" ? view.code : null;
  const shownFund = list?.find((fund) => fund.code === fundCode);
  const holdings = shownFund === undefined ? catalogFreshness(list ?? []) : fundFreshness(shownFund.status);
  const restoredTop = useRef(0);
  restoredTop.current = view.page === "overview" && view.startAt === null ? overviewScroll.current : 0;

  const stage = () => root.current?.closest(".page-stage") ?? null;
  useLayoutEffect(() => {
    stage()?.scrollTo({ top: restoredTop.current });
  }, [fundCode]);

  const changeOverview = (patch: Partial<OverviewState>) => {
    const current = view.page === "overview" ? view.state : DEFAULT_OVERVIEW;
    setParams(overviewParams({ ...current, ...patch }), { replace: true, state: location.state });
  };
  const openFund = useCallback((code: string) => {
    if (view.page === "overview") overviewScroll.current = stage()?.scrollTop ?? 0;
    const overview = view.page === "overview" ? overviewParams(view.state).toString() : readReturn(location.state)?.search;
    setParams(fundParams(code), { state: overview === undefined ? null : { overview } });
  }, [view, location.state, setParams]);
  const returnParams = () => new URLSearchParams(readReturn(location.state)?.search ?? "");
  const openOverview = () => setParams(returnParams());
  const openStock = (code: string) => {
    const query = returnParams();
    query.set("tab", "reverse");
    query.set("stock", code);
    setParams(query);
  };

  const body = (() => {
    if (funds.isError && list === null) return <ErrorState message="ETF 목록을 받지 못했습니다" retry={() => void funds.refetch()} />;
    if (list === null) return <Skeleton label="ETF 목록을 불러오는 중" shape="chart" minHeight={PAGE_SKELETON_HEIGHT} />;
    if (view.page === "fund") {
      return (
        <FundView
          key={view.code}
          code={view.code}
          funds={list}
          figures={figures}
          compareWith={view.compareWith}
          startAt={view.startAt}
          onBack={openOverview}
          onOpenFund={openFund}
          onOpenStock={openStock}
          onCompare={(other) => setParams(fundParams(view.code, other), { replace: true, state: location.state })}
        />
      );
    }
    const { state, startAt } = view;
    return (
      <div className="eb-page page-sections">
        <WallSection
          pageWidth={pageWidth}
          funds={list}
          marketCaps={figures.marketCapWon}
          window={state.window}
          selectedStock={state.stock}
          startAtStock={startAt === "stock"}
          pinnedFund={pinnedFund}
          onPinFund={setPinnedFund}
          onWindow={(window) => changeOverview({ window, stock: null })}
          onSelectStock={(stock) => changeOverview({ stock })}
          onOpenFund={openFund}
        />
        <MoveScoreSection onOpenFund={openFund} />
        <LeverageSection />
        <FlowSection pageWidth={pageWidth} window={state.flowWindow} holdingsDate={holdings?.asOf ?? null} startHere={startAt === "flows" && figures.aboveFlowsSettled} onWindow={(flowWindow) => changeOverview({ flowWindow })} onOpenFund={openFund} />
        <StockFlowSection onOpenStock={openStock} />
        <PremiumSection pageWidth={pageWidth} onOpenFund={openFund} />
        <MapSection pageWidth={pageWidth} funds={list} onOpenFund={openFund} />
        <FinderSection
          funds={list}
          figures={figures}
          query={state.query}
          kind={state.kind}
          sort={state.sort}
          everyFundShown={everyFundShown}
          onShowEveryFund={() => setEveryFundShown(true)}
          onQuery={(query) => changeOverview({ query })}
          onKind={(kind) => changeOverview({ kind })}
          onSort={(sort) => changeOverview({ sort })}
          onOpenFund={openFund}
        />
        <BundleSection funds={list} figures={figures} />
      </div>
    );
  })();

  return (
    <PageFrame
      title="ETF"
      drop
      freshness={{
        clock: { failed: holdings?.failed === true },
        content: holdings === null ? null : <DataDates holdings={holdings} flowDate={figures.flowDate} />,
      }}
    >
      <div ref={root}>{body}</div>
    </PageFrame>
  );
}
