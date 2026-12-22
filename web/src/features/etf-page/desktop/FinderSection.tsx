import { useMemo } from "react";
import { useEtfStock } from "../../../api/etf";
import type { EtfFundSummary } from "../../../api/generated/EtfFundSummary";
import { useSymbolSearch } from "../../../api/queries";
import { isEtfOrEtn, isStockCode } from "../../../lib/symbol";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import { Field } from "../../ui/Field";
import { Segmented, type SegmentedOption } from "../../ui/Segmented";
import type { FinderSort, FundKind } from "./desktopUrl";
import { asObject, plainWon, signedWon, toneOf, weightText } from "./etfText";
import { type FundFigures, MISSING_TEXT, ofKind, searchFunds, sortFoundFunds } from "./fundSearch";
import { PageBlock } from "./PageBlock";
import { changedHoldings } from "./stockMoves";

const FIRST_ROWS = 24;

const KIND_OPTIONS: readonly SegmentedOption<FundKind>[] = [
  { value: "all", label: "전체" },
  { value: "active", label: "액티브" },
  { value: "passive", label: "패시브" },
];

const KIND_NAME: Readonly<Record<FundKind, string>> = { all: "", active: "액티브 ", passive: "패시브 " };

const SORT_OPTIONS: readonly SegmentedOption<FinderSort>[] = [
  { value: "activity", label: "많이 바꾼 순" },
  { value: "flow_in", label: "돈이 들어온 순" },
  { value: "flow_out", label: "돈이 나간 순" },
  { value: "cap", label: "큰 순" },
  { value: "name", label: "이름순" },
];

function FundValue({ fund, sort, figures, heldBps }: { fund: EtfFundSummary; sort: FinderSort; figures: FundFigures; heldBps: number | undefined }) {
  if (heldBps !== undefined) return <><b>{weightText(heldBps)}%</b><small>비중</small></>;
  if (sort === "activity") {
    if (figures.activity.state !== "ready") return <><b>{MISSING_TEXT[figures.activity.state]}</b><small>바꾼 종목</small></>;
    const activity = figures.activity.byFund.get(fund.code);
    return activity === undefined
      ? <><b>바꾼 종목 없음</b><small>최근 {figures.activityDays}일</small></>
      : <><b>{changedHoldings(activity)}종목 바꿈</b><small>담음 {activity.bought}, 덜어냄 {activity.sold}</small></>;
  }
  if (sort === "cap") {
    if (figures.marketCapWon.state !== "ready") return <><b>{MISSING_TEXT[figures.marketCapWon.state]}</b><small>시가총액</small></>;
    const cap = figures.marketCapWon.byFund.get(fund.code);
    return <><b>{cap === undefined ? "자료 없음" : plainWon(cap)}</b><small>시가총액</small></>;
  }
  const flow = fund.netFlow5dWon;
  return <><b data-tone={toneOf(flow)}>{flow === null ? "자료 없음" : signedWon(flow)}</b><small>5일 자금</small></>;
}

function SortFailure({ sort, figures }: { sort: FinderSort; figures: FundFigures }) {
  const needed = sort === "activity" ? figures.activity : sort === "cap" ? figures.marketCapWon : null;
  if (needed?.state !== "failed") return null;
  return <ErrorState message={sort === "cap" ? "ETF 시가총액을 받지 못했습니다" : "ETF마다 바꾼 종목을 받지 못했습니다"} retry={needed.retry} />;
}

export function FinderSection({
  funds,
  figures,
  query,
  kind,
  sort,
  everyFundShown,
  onShowEveryFund,
  onQuery,
  onKind,
  onSort,
  onOpenFund,
}: {
  funds: readonly EtfFundSummary[];
  figures: FundFigures;
  query: string;
  kind: FundKind;
  sort: FinderSort;
  everyFundShown: boolean;
  onShowEveryFund: () => void;
  onQuery: (next: string) => void;
  onKind: (next: FundKind) => void;
  onSort: (next: FinderSort) => void;
  onOpenFund: (code: string) => void;
}) {
  const wanted = query.trim();
  const inKind = useMemo(() => ofKind(funds, kind), [funds, kind]);
  const named = useMemo(() => searchFunds(inKind, wanted), [inKind, wanted]);
  const byStock = wanted !== "" && searchFunds(funds, wanted).length === 0;
  const stockSearch = useSymbolSearch(byStock ? wanted : "");
  const searched = stockSearch.data?.q === wanted ? stockSearch.data.rows : null;
  const stock = byStock ? (searched?.find((row) => isStockCode(row.code) && !isEtfOrEtn(row.kind)) ?? null) : null;
  const holders = useEtfStock(stock?.code ?? null);
  const heldBps = useMemo(
    () => (stock === null || holders.data === undefined ? null : new Map(holders.data.holders.map((holder) => [holder.fund.code, holder.weightBps]))),
    [stock, holders.data],
  );
  const found = useMemo(() => {
    if (byStock) return heldBps === null ? [] : inKind.filter((fund) => heldBps.has(fund.code)).toSorted((a, b) => heldBps.get(b.code)! - heldBps.get(a.code)!);
    return sortFoundFunds(named, sort, figures);
  }, [byStock, heldBps, inKind, named, sort, figures]);
  const stockFailed = byStock && (stockSearch.isError || holders.isError);
  const waiting = byStock && !stockFailed && (searched === null || (stock !== null && holders.data === undefined));
  const shown = everyFundShown || wanted !== "" ? found : found.slice(0, FIRST_ROWS);

  return (
    <PageBlock
      name="ETF 찾기"
      title="ETF 찾기"
      lead={
        stock !== null && found.length > 0
          ? `${asObject(stock.name)} 담고 있는 ETF ${found.length}개를 비중이 큰 순서로 보여 줍니다.`
          : "ETF 이름, 운용사, 종목 이름으로 찾습니다. 종목 이름을 넣으면 그 종목을 담고 있는 ETF가 나옵니다."
      }
    >
      <div className="eb-tools">
        <Field className="eb-search" type="search" label="ETF나 종목 이름" placeholder="예: 반도체, 타임폴리오, 삼성전자" value={query} onChange={(event) => onQuery(event.target.value)} autoComplete="off" />
        <Segmented label="운용 방식" mode="pressed" options={KIND_OPTIONS} value={kind} onChange={onKind} />
        <Segmented label="정렬" mode="pressed" options={SORT_OPTIONS} value={sort} onChange={onSort} />
      </div>
      {wanted === "" && <SortFailure sort={sort} figures={figures} />}
      {stockFailed ? (
        <ErrorState message="종목으로 ETF를 찾지 못했습니다" retry={() => void (stockSearch.isError ? stockSearch.refetch() : holders.refetch())} />
      ) : waiting ? (
        <Skeleton label="종목을 담은 ETF를 찾는 중" shape="row" />
      ) : stock !== null && found.length === 0 ? (
        <EmptyState title={`${asObject(stock.name)} 담고 있는 ${KIND_NAME[kind]}ETF가 없습니다`} />
      ) : found.length === 0 ? (
        <EmptyState title="맞는 ETF나 종목이 없습니다">이름의 일부만 넣어 보세요.</EmptyState>
      ) : (
        <ul className="eb-funds" aria-label="ETF">
          {shown.map((fund) => (
            <li key={fund.code}>
              <button type="button" className="eb-fund" data-code={fund.code} onClick={() => onOpenFund(fund.code)}>
                <span className="eb-fund-name"><b>{fund.name}</b><small>{fund.issuer}, {fund.style === "active" ? "액티브" : "패시브"}, {fund.holdingsCount}종목</small></span>
                <span className="eb-fund-value"><FundValue fund={fund} sort={sort} figures={figures} heldBps={heldBps?.get(fund.code)} /></span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {shown.length < found.length && <button type="button" className="btn eb-more" onClick={() => onShowEveryFund()}>ETF {found.length}개 모두 보기</button>}
    </PageBlock>
  );
}
