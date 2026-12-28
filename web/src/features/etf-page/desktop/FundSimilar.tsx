import { useMemo } from "react";
import { SlidingPlate } from "../../overlay/PagePlate";
import { useEtfFund, useEtfSimilar } from "../../../api/etf";
import type { EtfFundSummary } from "../../../api/generated/EtfFundSummary";
import type { EtfHolding } from "../../../api/generated/EtfHolding";
import { ErrorState, Skeleton } from "../../overlay/State";
import { overlapBps } from "../etfModel";
import { weightText } from "./etfText";
import { comparedHoldings } from "./fundStory";
import { PageBlock } from "./PageBlock";
import { partner } from "../../../lib/josa";

function CompareBar({ bps, largest }: { bps: number; largest: number }) {
  return (
    <span className="eb-compare-bar">
      {bps === 0 ? <span className="eb-quiet">없음</span> : <><i style={{ width: `${(bps / largest) * 78}%` }} /><span>{weightText(bps)}%</span></>}
    </span>
  );
}

function FundComparison({ fund, holdings, other, onOpenFund }: { fund: EtfFundSummary; holdings: readonly EtfHolding[]; other: EtfFundSummary; onOpenFund: (code: string) => void }) {
  const detail = useEtfFund(other.code);
  if (detail.isError && detail.data === undefined) return <ErrorState message="견줄 ETF의 구성을 받지 못했습니다" retry={() => void detail.refetch()} />;
  if (detail.data === undefined) return <Skeleton label="견줄 ETF의 구성을 불러오는 중" shape="row" rows={8} />;
  const rows = comparedHoldings(holdings, detail.data.holdings);
  const largest = Math.max(1, ...rows.map((row) => Math.max(row.ownBps, row.otherBps)));
  return (
    <div role="group" aria-label={`${partner(fund.name)} ${other.name} 비교`}>
      <div className="eb-compare" data-head="true"><b>{fund.name}</b><span /><b>{other.name}</b></div>
      {rows.map((row) => (
        <div key={row.code} className="eb-compare">
          <CompareBar bps={row.ownBps} largest={largest} />
          <span className="eb-compare-name">{row.name}</span>
          <CompareBar bps={row.otherBps} largest={largest} />
        </div>
      ))}
      <button type="button" className="btn eb-more" onClick={() => onOpenFund(other.code)}>{other.name} 열기</button>
    </div>
  );
}

export function FundSimilar({
  fund,
  funds,
  holdings,
  compareWith,
  startHere,
  onCompare,
  onOpenFund,
}: {
  fund: EtfFundSummary;
  funds: readonly EtfFundSummary[];
  holdings: readonly EtfHolding[];
  compareWith: string | null;
  startHere: boolean;
  onCompare: (code: string) => void;
  onOpenFund: (code: string) => void;
}) {
  const similar = useEtfSimilar(fund.code);
  const items = similar.data?.items ?? [];
  const asked = compareWith === fund.code ? undefined : funds.find((entry) => entry.code === compareWith);
  const other = asked ?? items[0]?.fund ?? null;
  const otherDetail = useEtfFund(other?.code ?? null);
  const otherHoldings = otherDetail.data?.holdings;
  const overlap = useMemo(() => (otherHoldings === undefined ? null : overlapBps(holdings, otherHoldings)), [holdings, otherHoldings]);

  if (similar.data !== undefined && other === null) return null;
  return (
    <PageBlock
      name="겹치는 ETF"
      headline={other === null || overlap === null ? null : `${partner(other.name)} ${Math.round(overlap / 100)}% 겹칩니다`}
      lead="두 ETF에 함께 들어 있는 비중을 더한 값입니다."
      startHere={startHere}
    >
      {similar.isError && similar.data === undefined && <ErrorState message="겹치는 ETF를 받지 못했습니다" retry={() => void similar.refetch()} />}
      {similar.isPending && <Skeleton label="겹치는 ETF를 불러오는 중" shape="row" />}
      <div className="eb-similar">
        <div role="group" aria-label="겹치는 ETF 목록">
          <SlidingPlate soft />
          {items.map((item) => (
            <button key={item.fund.code} type="button" className="eb-similar-row" data-code={item.fund.code} aria-pressed={item.fund.code === other?.code} onClick={() => onCompare(item.fund.code)}>
              <span className="eb-row-name">{item.fund.name}</span>
              <span className="eb-meter" aria-hidden="true"><i style={{ width: `${item.overlapBps / 100}%` }} /></span>
              <b>{Math.round(item.overlapBps / 100)}%</b>
            </button>
          ))}
        </div>
        {other !== null && <FundComparison fund={fund} holdings={holdings} other={other} onOpenFund={onOpenFund} />}
      </div>
    </PageBlock>
  );
}
