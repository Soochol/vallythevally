import { useMemo, useState } from "react";
import type { Market } from "../../api/generated/Market";
import { useMarketFlow } from "../../session/marketOverview";
import {
  EmptyState,
  ErrorState,
  PhoneTable,
  type PhoneTableSort,
  Segmented,
  type SegmentedOption,
  Skeleton,
} from "../phone-ui";
import { useOverviewOn } from "../status/marketFeed";
import { sortByValue } from "../../lib/sortByValue";
import { FlowValue } from "./FlowValue";
import {
  buildMarketActorRows,
  buildMarketRecentDays,
  type MarketActorRow,
  type MarketRecentInvestorRow,
} from "./investorBrokerModel";

const MARKET_OPTIONS: readonly SegmentedOption<Market>[] = [
  { value: "kospi", label: "코스피" },
  { value: "kosdaq", label: "코스닥" },
];

const VALUE_COLUMN_WIDTH = 82;

type ActorColumnKey = "name" | "kospi" | "kosdaq" | "sum";

const ACTOR_SORT_VALUE: Readonly<Record<ActorColumnKey, (row: MarketActorRow) => number | string | null>> = {
  name: (row) => row.label,
  kospi: (row) => row.kospiEok,
  kosdaq: (row) => row.kosdaqEok,
  sum: (row) => row.sumEok,
};

function sortActorRows(rows: readonly MarketActorRow[], sort: PhoneTableSort<ActorColumnKey> | null): readonly MarketActorRow[] {
  if (sort === null) return rows;
  const sorted = (group: readonly MarketActorRow[]) => sortByValue(group, sort.direction, ACTOR_SORT_VALUE[sort.key]);
  const details = rows.filter((row) => row.partOfInstitution);
  return sorted(rows.filter((row) => !row.partOfInstitution)).flatMap((row) =>
    row.subject === "institution" ? [row, ...sorted(details)] : [row],
  );
}

interface RecentRow extends Omit<MarketRecentInvestorRow, "date" | "dateLabel"> {
  readonly key: string;
  readonly label: string;
  readonly total: boolean;
}

function withRecentTotal(rows: readonly MarketRecentInvestorRow[]): readonly RecentRow[] {
  const days = rows.map((row): RecentRow => ({ ...row, key: row.date, label: row.dateLabel, total: false }));
  if (days.length < 2) return days;
  const sumOf = (pick: (row: RecentRow) => number) => days.reduce((total, row) => total + pick(row), 0);
  return [
    ...days,
    {
      key: "total",
      label: `${days.length}일 합계`,
      total: true,
      foreignEok: sumOf((row) => row.foreignEok),
      institutionEok: sumOf((row) => row.institutionEok),
      individualEok: sumOf((row) => row.individualEok),
    },
  ];
}

export interface InvestorsSectionProps {
  readonly live: boolean;
}

export function InvestorsSection({ live }: InvestorsSectionProps) {
  const [recentMarket, setRecentMarket] = useState<Market>("kospi");
  const [sort, setSort] = useState<PhoneTableSort<ActorColumnKey> | null>(null);
  const flowOn = useOverviewOn("flow");
  const kospiFlow = useMarketFlow("kospi", "5", { enabled: live && flowOn });
  const kosdaqFlow = useMarketFlow("kosdaq", "5", { enabled: live && flowOn });
  const recentFlow = recentMarket === "kospi" ? kospiFlow : kosdaqFlow;

  const actorRows = useMemo(
    () => buildMarketActorRows(kospiFlow.data, kosdaqFlow.data),
    [kospiFlow.data, kosdaqFlow.data],
  );
  const shownActorRows = useMemo(() => sortActorRows(actorRows, sort), [actorRows, sort]);
  const recentRows = useMemo(() => withRecentTotal(buildMarketRecentDays(recentFlow.data, 5)), [recentFlow.data]);

  const isPending = flowOn && (kospiFlow.isPending || kosdaqFlow.isPending) && actorRows.length === 0;
  const isError = flowOn && (kospiFlow.isError || kosdaqFlow.isError) && actorRows.length === 0;
  const recentPending = flowOn && recentFlow.isPending && recentRows.length === 0;
  const recentError = flowOn && recentFlow.isError && recentRows.length === 0;

  return (
    <div className="phone-flow-scroll" data-testid="flow-investors-section">
      <section
        className="phone-flow-card"
        aria-label="투자자별 순매수"
        data-testid="flow-investors-market"
      >
        <div className="phone-flow-head">
          <h2 className="phone-flow-heading">
            <span>투자자별 순매수</span>
            <span className="phone-flow-sub">오늘, 억 원</span>
          </h2>
        </div>

        {!flowOn ? (
          <EmptyState kind="none" title="현재 연결에서는 시장 투자자 집계를 볼 수 없습니다" />
        ) : isPending ? (
          <Skeleton shape="row" rows={5} label="투자자별 순매수를 불러오는 중입니다" />
        ) : isError ? (
          <ErrorState
            message="투자자별 순매수를 불러오지 못했습니다"
            retry={() => {
              void kospiFlow.refetch();
              void kosdaqFlow.refetch();
            }}
          />
        ) : actorRows.length === 0 ? (
          <EmptyState kind="none" title="투자자별 순매수 자료가 없습니다" />
        ) : (
          <PhoneTable<MarketActorRow, ActorColumnKey>
            flow
            density="compact"
            ariaLabel="투자자별 순매수 표"
            rows={shownActorRows}
            getRowKey={(row) => row.subject}
            rowKind={(row) => (row.partOfInstitution ? "child" : undefined)}
            rowData={(row) => ({ "data-subject": row.subject })}
            sort={sort}
            onSortChange={setSort}
            columns={[
              { key: "name", label: "투자자", sortable: true, defaultSort: "asc", render: (row) => row.label },
              { key: "kospi", label: "코스피 억", numeric: true, sortable: true, width: VALUE_COLUMN_WIDTH, render: (row) => <FlowValue value={row.kospiEok} /> },
              { key: "kosdaq", label: "코스닥 억", numeric: true, sortable: true, width: VALUE_COLUMN_WIDTH, render: (row) => <FlowValue value={row.kosdaqEok} /> },
              { key: "sum", label: "합계 억", numeric: true, sortable: true, width: VALUE_COLUMN_WIDTH, render: (row) => <FlowValue value={row.sumEok} /> },
            ]}
          />
        )}
      </section>

      <section
        className="phone-flow-card"
        aria-label="최근 5일 투자자별 순매수"
        data-testid="flow-investors-recent"
      >
        <div className="phone-flow-head">
          <h2 className="phone-flow-heading">
            <span>최근 5일</span>
            <span className="phone-flow-sub">억 원</span>
          </h2>
          <Segmented<Market>
            label="최근 5일 시장 선택"
            size="sm"
            options={MARKET_OPTIONS}
            value={recentMarket}
            onChange={setRecentMarket}
          />
        </div>

        {!flowOn ? (
          <EmptyState kind="none" title="현재 연결에서는 최근 5일 집계를 볼 수 없습니다" />
        ) : recentPending ? (
          <Skeleton shape="row" rows={4} label="최근 5일 순매수를 불러오는 중입니다" />
        ) : recentError ? (
          <ErrorState message="최근 5일 순매수를 불러오지 못했습니다" retry={() => void recentFlow.refetch()} />
        ) : recentRows.length === 0 ? (
          <EmptyState kind="none" title="최근 5일 투자자 자료가 없습니다" />
        ) : (
          <PhoneTable<RecentRow>
            flow
            density="compact"
            ariaLabel="최근 5일 시장 투자자 순매수"
            rows={recentRows}
            getRowKey={(row) => row.key}
            rowKind={(row) => (row.total ? "total" : undefined)}
            rowData={(row): Readonly<Record<`data-${string}`, string>> => (row.total ? {} : { "data-day": row.key })}
            columns={[
              { key: "date", label: "날짜", render: (row) => <span className="num">{row.label}</span> },
              { key: "foreign", label: "외국인", numeric: true, width: VALUE_COLUMN_WIDTH, render: (row) => <FlowValue value={row.foreignEok} /> },
              { key: "institution", label: "기관", numeric: true, width: VALUE_COLUMN_WIDTH, render: (row) => <FlowValue value={row.institutionEok} /> },
              { key: "individual", label: "개인", numeric: true, width: VALUE_COLUMN_WIDTH, render: (row) => <FlowValue value={row.individualEok} /> },
            ]}
          />
        )}
      </section>
    </div>
  );
}
