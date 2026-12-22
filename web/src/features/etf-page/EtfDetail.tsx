import { useMemo, useState } from "react";
import { useEtfChanges, useEtfFund, useEtfHistory, useEtfShares } from "../../api/etf";
import type { EtfChangeRow } from "../../api/generated/EtfChangeRow";
import type { EtfFundSummary } from "../../api/generated/EtfFundSummary";
import type { EtfHolding } from "../../api/generated/EtfHolding";
import { ApiRequestError } from "../../api/http";
import { useSendSymbol } from "../pages/sendSymbol";
import { Segmented, type SegmentedOption } from "../ui/Segmented";
import { panelDomId, tabDomId } from "../ui/Tabs";
import { AccumulationTab } from "./AccumulationTab";
import { CumulativeCurve } from "./CumulativeCurve";
import { Failure, Loading, Notice } from "./EtfStates";
import { FlowTab } from "./FlowTab";
import { type DrillBackAction, FundBar } from "./FundBar";
import { HistoryTab } from "./HistoryTab";
import { HoldingsTable } from "./HoldingsTable";
import { OverlapTab } from "./OverlapTab";
import { ReverseTab } from "./ReverseTab";
import { ScopeBar } from "./ScopeBar";
import { SharesTab, toSharesDays } from "./SharesTab";
import { SimilarTab } from "./SimilarTab";
import { Treemap } from "./Treemap";
import {
  type TabId,
  type TreemapLens,
  formatPercent,
  formatRealChange,
  holdingsBreadth,
  isGlobalTab,
  maAlignedCount,
  rankHoldings,
} from "./etfModel";
import type {
  AccumulationUrlState,
  FlowUrlState,
  HistoryUrlState,
  HoldingsUrlState,
  OverlapUrlState,
  ReverseUrlState,
  SharesUrlState,
  SimilarUrlState,
} from "./etfUrlState";
import { nextSort } from "./tableSort";

export type { TabId } from "./etfModel";
export { TABS, tabOf } from "./ScopeBar";

const LENS_OPTIONS: readonly SegmentedOption<TreemapLens>[] = [
  { value: "weight", label: "비중 강도" },
  { value: "ma", label: "이평선 추세" },
  { value: "flow", label: "최근 매집" },
];

function LensInfoBar({
  lens,
  hovered,
  changeRow,
  hasChanges,
}: {
  lens: TreemapLens;
  hovered: EtfHolding | null;
  changeRow: EtfChangeRow | undefined;
  hasChanges: boolean;
}) {
  if (hovered !== null) {
    const aligned = maAlignedCount(hovered.ma);
    const changeLabel =
      changeRow === undefined
        ? null
        : changeRow.kind === "added"
          ? "신규 편입"
          : changeRow.kind === "removed"
            ? "편출"
            : changeRow.realChange === null
              ? "유지"
              : formatRealChange(changeRow.realChange);
    return (
      <div className="etf-lens-bar" data-hover="true" role="status">
        <span className="etf-lens-focus-name">{hovered.name}</span>
        <span className="etf-row-code">{hovered.code}</span>
        <span className="etf-lens-focus-stat">비중 {formatPercent(hovered.weightBps)}</span>
        <span className="etf-lens-focus-stat">이평 정배열 {aligned}/3</span>
        {changeLabel !== null && <span className="etf-lens-focus-stat">최근 {changeLabel}</span>}
      </div>
    );
  }
  if (lens === "ma") {
    return (
      <div className="etf-lens-bar">
        <span className="etf-lens-swatch" data-swatch="up">3▲ 정배열</span>
        <span className="etf-lens-swatch" data-swatch="warn">혼조</span>
        <span className="etf-lens-swatch" data-swatch="down">하회</span>
        <span className="etf-lens-swatch" data-swatch="none">자료 없음</span>
      </div>
    );
  }
  if (lens === "flow") {
    return (
      <div className="etf-lens-bar">
        {hasChanges ? (
          <>
            <span className="etf-lens-swatch" data-swatch="accent">편입</span>
            <span className="etf-lens-swatch" data-swatch="up">늘림</span>
            <span className="etf-lens-swatch" data-swatch="down">줄임</span>
            <span className="etf-lens-swatch" data-swatch="warn">편출</span>
            <span className="etf-lens-swatch" data-swatch="none">유지</span>
          </>
        ) : (
          <span className="etf-lens-note">최근 수집된 편입 변경 이력이 아직 없습니다</span>
        )}
      </div>
    );
  }
  return (
    <div className="etf-lens-bar">
      <span className="etf-lens-note">칸 면적과 밝기가 종목 비중을 나타냅니다 · 올리면 곡선과 표가 함께 강조됩니다</span>
    </div>
  );
}

function HoldingsTab({
  code,
  state,
  onChange,
  onOpenReverse,
}: {
  code: string;
  state: HoldingsUrlState;
  onChange: (next: HoldingsUrlState) => void;
  onOpenReverse: (stockCode: string) => void;
}) {
  const { lens } = state;
  const [hoveredCode, setHoveredCode] = useState<string | null>(null);
  const detail = useEtfFund(code);
  const history = useEtfHistory(code);
  const latestPair = history.data?.pairs[0] ?? null;
  const changes = useEtfChanges(code, latestPair);
  const send = useSendSymbol();
  const pick = (holding: EtfHolding) => send({ code: holding.code, name: holding.name });

  const changesByCode = useMemo(() => {
    const map = new Map<string, EtfChangeRow>();
    for (const row of changes.data?.rows ?? []) map.set(row.code, row);
    return map;
  }, [changes.data]);

  const holdings = detail.data?.holdings ?? [];
  const ranked = useMemo(() => rankHoldings(holdings), [holdings]);

  if (detail.isPending) return <Loading label="구성을 불러오는 중입니다" />;
  if (detail.isError) {
    const missing = detail.error instanceof ApiRequestError && detail.error.code === "not_found";
    return missing ? (
      <Notice title="찾을 수 없는 ETF입니다" role="alert" />
    ) : (
      <Failure what="구성" retry={() => void detail.refetch()} />
    );
  }

  const hovered = hoveredCode === null ? null : holdings.find((item) => item.code === hoveredCode) ?? null;

  return (
    <>
      <section className="etf-card" aria-label="트리맵">
        <div className="etf-card-head">
          <h3 className="page-section-title">전 종목 트리맵</h3>
          <Segmented
            label="트리맵 렌즈"
            mode="pressed"
            size="sm"
            className="etf-lens-seg"
            options={LENS_OPTIONS}
            value={lens}
            onChange={(next) => onChange({ ...state, lens: next })}
          />
        </div>
        <LensInfoBar
          lens={lens}
          hovered={hovered}
          changeRow={hovered === null ? undefined : changesByCode.get(hovered.code)}
          hasChanges={changesByCode.size > 0}
        />
        <Treemap
          holdings={holdings}
          lens={lens}
          changesByCode={changesByCode}
          hoveredCode={hoveredCode}
          onHover={setHoveredCode}
          onPick={pick}
        />
      </section>
      <section className="etf-card" aria-label="누적 비중">
        <h3 className="page-section-title">누적 비중 곡선</h3>
        <CumulativeCurve curve={ranked} hoveredCode={hoveredCode} />
      </section>
      <section className="etf-card etf-card-wide" aria-label="구성 표">
        <div className="etf-card-head">
          <h3 className="page-section-title">구성 표</h3>
          <span className="etf-table-hint">행 클릭: 연동 차트로 보내기</span>
        </div>
        <HoldingsTable
          ranked={ranked}
          changesByCode={changesByCode}
          hoveredCode={hoveredCode}
          sort={state.order}
          onSort={(key) => onChange({ ...state, order: nextSort(state.order, key) })}
          onHover={setHoveredCode}
          onPick={pick}
          onReverseStock={onOpenReverse}
        />
      </section>
    </>
  );
}

interface EtfDetailProps {
  fund: EtfFundSummary | null;
  requestedCode: string | null;
  funds: readonly EtfFundSummary[];
  tab: TabId;
  basket: readonly string[];
  accumulationState: AccumulationUrlState;
  flowState: FlowUrlState;
  holdingsState: HoldingsUrlState;
  historyState: HistoryUrlState;
  sharesState: SharesUrlState;
  overlapState: OverlapUrlState;
  reverseState: ReverseUrlState;
  similarState: SimilarUrlState;
  drillBack: DrillBackAction | null;
  railOpen: boolean;
  railId: string;
  onToggleRail: () => void;
  onAccumulationChange: (next: AccumulationUrlState) => void;
  onFlowChange: (next: FlowUrlState) => void;
  onHoldingsChange: (next: HoldingsUrlState) => void;
  onHistoryChange: (next: HistoryUrlState) => void;
  onSharesChange: (next: SharesUrlState) => void;
  onOverlapChange: (next: OverlapUrlState) => void;
  onReverseChange: (next: ReverseUrlState) => void;
  onSimilarChange: (next: SimilarUrlState) => void;
  onTab: (tab: TabId) => void;
  onToggleBasket: (code: string) => void;
  onStock: (code: string | null) => void;
  onOpenFund: (code: string) => void;
  onOpenShares: (code: string) => void;
  onOpenReverse: (stockCode: string) => void;
  onComparePair: (codeA: string, codeB: string) => void;
}

function Panel({
  fund,
  requestedCode,
  funds,
  tab,
  basket,
  accumulationState,
  flowState,
  holdingsState,
  historyState,
  sharesState,
  overlapState,
  reverseState,
  similarState,
  drillBack,
  onAccumulationChange,
  onFlowChange,
  onHoldingsChange,
  onHistoryChange,
  onSharesChange,
  onOverlapChange,
  onReverseChange,
  onSimilarChange,
  onTab,
  onToggleBasket,
  onStock,
  onOpenFund,
  onOpenShares,
  onOpenReverse,
  onComparePair,
}: EtfDetailProps) {
  if (tab === "overlap") {
    return (
      <OverlapTab
        basket={basket}
        funds={funds}
        state={overlapState}
        drillBack={drillBack}
        onChange={onOverlapChange}
        onOpenReverse={onOpenReverse}
      />
    );
  }
  if (tab === "reverse") {
    return (
      <ReverseTab
        state={reverseState}
        basket={basket}
        drillBack={drillBack}
        onStock={onStock}
        onChange={onReverseChange}
        onOpenFund={onOpenFund}
        onToggleBasket={onToggleBasket}
      />
    );
  }
  if (tab === "accumulation") {
    return (
      <AccumulationTab
        state={accumulationState}
        onChange={onAccumulationChange}
        onOpenFund={onOpenFund}
        onOpenReverse={onOpenReverse}
      />
    );
  }
  if (tab === "flows") {
    return (
      <FlowTab
        state={flowState}
        onChange={onFlowChange}
        onOpenShares={onOpenShares}
        onOpenAccumulation={() => onTab("accumulation")}
      />
    );
  }
  if (tab === "shares") {
    const targetCode = fund?.code ?? requestedCode;
    if (targetCode !== null) {
      return (
        <SharesTab
          key={targetCode}
          code={targetCode}
          state={sharesState}
          onChange={onSharesChange}
          onOpenFlows={() => onTab("flows")}
          onOpenHistory={() => onTab("history")}
        />
      );
    }
  }
  if (tab === "holdings" && fund) {
    return (
      <HoldingsTab
        key={fund.code}
        code={fund.code}
        state={holdingsState}
        onChange={onHoldingsChange}
        onOpenReverse={onOpenReverse}
      />
    );
  }
  if (tab === "history" && fund) {
    return (
      <HistoryTab
        key={fund.code}
        code={fund.code}
        state={historyState}
        onChange={onHistoryChange}
        onOpenReverse={onOpenReverse}
      />
    );
  }
  if (tab === "similar" && fund) {
    return (
      <SimilarTab
        key={fund.code}
        code={fund.code}
        fundName={fund.name}
        basket={basket}
        state={similarState}
        onChange={onSimilarChange}
        onOpenFund={onOpenFund}
        onComparePair={onComparePair}
        onToggleBasket={onToggleBasket}
      />
    );
  }
  return <Notice title="ETF를 고르세요">왼쪽 목록에서 ETF를 고르세요</Notice>;
}

export function EtfDetail(props: EtfDetailProps) {
  const { fund, requestedCode, tab, basket, sharesState, drillBack, railOpen, railId, onToggleRail, onTab, onToggleBasket } =
    props;
  const send = useSendSymbol();
  const isFundScope = !isGlobalTab(tab);
  const fundDetail = useEtfFund(isFundScope && fund !== null ? fund.code : null);
  const outOfCatalogCode = tab === "shares" && fund === null ? requestedCode : null;
  const outOfCatalogShares = useEtfShares(outOfCatalogCode, toSharesDays(sharesState.days));
  const fallback =
    outOfCatalogCode !== null && outOfCatalogShares.data !== undefined
      ? { code: outOfCatalogCode, name: outOfCatalogShares.data.name ?? outOfCatalogCode }
      : null;
  const breadth = useMemo(
    () => (fundDetail.data ? holdingsBreadth(fundDetail.data.holdings) : null),
    [fundDetail.data],
  );
  const inBasket = fund !== null && basket.includes(fund.code);
  const showFundBar = isFundScope && (fund !== null || fallback !== null);

  return (
    <section className="etf-detail" aria-label={isFundScope && fund !== null ? `${fund.name} 상세` : "ETF 상세"}>
      <ScopeBar
        tab={tab}
        basketCount={basket.length}
        railOpen={railOpen}
        railId={railId}
        onToggleRail={onToggleRail}
        onTab={onTab}
      />
      {showFundBar && (
        <FundBar
          fund={fund}
          fallback={fallback}
          breadth={breadth}
          inBasket={inBasket}
          drillBack={drillBack}
          onToggleBasket={onToggleBasket}
          onOpenChart={send}
          onOpenFlows={fund === null ? () => onTab("flows") : undefined}
        />
      )}
      <div role="tabpanel" id={panelDomId("etf", tab)} aria-labelledby={tabDomId("etf", tab)} className="etf-panel">
        <Panel {...props} />
      </div>
    </section>
  );
}
