import type { EtfFundSummary } from "../../api/generated/EtfFundSummary";
import { PhoneTable, type PhoneTableColumn, type PhoneTableSort } from "../phone-ui";
import { type FundSort, formatPercent } from "./etfModel";
import { Eok, EtfName, SignedEok } from "./PhoneEtfCells";

type FundColumnKey = "name" | "flow" | "aum" | "extra";

const SORT_OF_FUND_SORT: Readonly<Record<FundSort, PhoneTableSort<FundColumnKey>>> = {
  name: { key: "name", direction: "asc" },
  flow_in: { key: "flow", direction: "desc" },
  flow_out: { key: "flow", direction: "asc" },
  aum: { key: "aum", direction: "desc" },
  top5: { key: "extra", direction: "desc" },
  effective: { key: "extra", direction: "desc" },
  activity: { key: "extra", direction: "desc" },
  count: { key: "extra", direction: "desc" },
};

function ActivityCounts({ fund }: { readonly fund: EtfFundSummary }) {
  const activity = fund.recentActivity;
  const buys = activity === null ? 0 : activity.added + activity.increased;
  const sells = activity === null ? 0 : activity.removed + activity.decreased;
  if (buys === 0 && sells === 0) return <span className="etf-muted">-</span>;
  return (
    <span className="phone-etf-counts" role="img" aria-label={`최근 리밸런싱 매수 ${buys}건 매도 ${sells}건`}>
      {buys > 0 && <span data-direction="up">+{buys}</span>}
      {sells > 0 && <span data-direction="down">−{sells}</span>}
    </span>
  );
}

function extraColumnOf(sort: FundSort): PhoneTableColumn<EtfFundSummary, FundColumnKey> {
  const column = { key: "extra", numeric: true, sortable: true, width: 64 } as const;
  if (sort === "top5") return { ...column, label: "상위 5", render: (fund) => formatPercent(fund.top5WeightBps) };
  if (sort === "effective") return { ...column, label: "실효", render: (fund) => fund.effectiveHoldings.toFixed(1) };
  if (sort === "activity") return { ...column, label: "변동", render: (fund) => <ActivityCounts fund={fund} /> };
  return { ...column, label: "종목", width: 58, render: (fund) => fund.holdingsCount };
}

function fundSortOf(next: PhoneTableSort<FundColumnKey>, current: FundSort): FundSort {
  if (next.key === "flow") return next.direction === "asc" ? "flow_out" : "flow_in";
  if (next.key === "extra") return SORT_OF_FUND_SORT[current].key === "extra" ? current : "count";
  return next.key;
}

export function PhoneFundList({
  funds,
  sort,
  onSort,
  onOpen,
}: {
  readonly funds: readonly EtfFundSummary[];
  readonly sort: FundSort;
  readonly onSort: (next: FundSort) => void;
  readonly onOpen: (code: string) => void;
}) {
  return (
    <PhoneTable<EtfFundSummary, FundColumnKey>
      flow
      density="compact"
      className="phone-etf-table"
      ariaLabel="ETF 목록"
      rows={funds}
      getRowKey={(fund) => fund.code}
      rowData={(fund) => ({ "data-code": fund.code })}
      sort={SORT_OF_FUND_SORT[sort]}
      onSortChange={(next) => onSort(fundSortOf(next, sort))}
      onRowClick={(fund) => onOpen(fund.code)}
      columns={[
        { key: "name", label: "ETF", sortable: true, defaultSort: "asc", render: (fund) => <EtfName name={fund.name} /> },
        { key: "flow", label: "5일 유입 억", numeric: true, sortable: true, width: 92, render: (fund) => <SignedEok won={fund.netFlow5dWon} /> },
        { key: "aum", label: "순자산 억", numeric: true, sortable: true, width: 74, render: (fund) => <Eok won={fund.latestAumWon} /> },
        extraColumnOf(sort),
      ]}
    />
  );
}
