import { memo, useMemo, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { EmptyState, PhoneTable, type PhoneTableSort } from "../phone-ui";
import { useWatchlistUnread, WatchlistUnread } from "../watch/WatchlistUnread";
import {
  buildWhaleProgramGroups,
  type ScatterQuadrant,
  type WhaleProgramPairInput,
  type WhaleProgramPairItem,
} from "./flowModel";
import { sortByValue } from "../../lib/sortByValue";
import { FlowValue } from "./FlowValue";

export interface WhaleProgramGroupsProps {
  readonly items: readonly WhaleProgramPairInput[];
  readonly hasWatchlist: boolean;
  readonly onSelectSymbol: (symbol: SymbolCode) => void;
}

type PairColumnKey = "name" | "whale" | "program" | "sum";

type PairTableRow =
  | { readonly kind: "group"; readonly id: ScatterQuadrant; readonly label: string }
  | { readonly kind: "item"; readonly item: WhaleProgramPairItem };

const PAIR_SORT_VALUE: Readonly<Record<PairColumnKey, (item: WhaleProgramPairItem) => number | string>> = {
  name: (item) => item.name,
  whale: (item) => item.whaleNetMillionWon,
  program: (item) => item.programNetMillionWon,
  sum: (item) => item.whaleNetMillionWon + item.programNetMillionWon,
};

export const WhaleProgramGroups = memo(function WhaleProgramGroups({
  items,
  hasWatchlist,
  onSelectSymbol,
}: WhaleProgramGroupsProps) {
  const model = useMemo(() => buildWhaleProgramGroups(items), [items]);
  const unread = useWatchlistUnread();
  const [sort, setSort] = useState<PhoneTableSort<PairColumnKey> | null>(null);
  const rows = useMemo<readonly PairTableRow[]>(
    () =>
      model.groups.flatMap((group): PairTableRow[] => [
        { kind: "group", id: group.id, label: group.label },
        ...(sort === null ? group.items : sortByValue(group.items, sort.direction, PAIR_SORT_VALUE[sort.key])).map(
          (item): PairTableRow => ({ kind: "item", item }),
        ),
      ]),
    [model.groups, sort],
  );

  return (
    <section
      className="phone-flow-groups-card"
      aria-label="고래 프로그램 비교"
      data-testid="flow-whale-groups"
    >
      {model.totalCount === 0 && unread ? (
        <WatchlistUnread />
      ) : model.totalCount === 0 ? (
        <EmptyState
          kind="none"
          title={hasWatchlist ? "비교할 수급 자료가 아직 없습니다" : "관심종목이 비어 있습니다"}
        >
          <p>
            {hasWatchlist
              ? "관심종목의 고래 · 프로그램 순매수가 들어오면 방향별로 묶어 보여 드립니다."
              : "관심종목에 종목을 담으면 고래와 프로그램 방향을 함께 비교할 수 있습니다."}
          </p>
        </EmptyState>
      ) : (
        <PhoneTable<PairTableRow, PairColumnKey>
          flow
          density="compact"
          ariaLabel="고래 프로그램 비교 표"
          rows={rows}
          getRowKey={(row) => (row.kind === "group" ? row.id : row.item.symbol)}
          rowKind={(row) => (row.kind === "group" ? "group" : undefined)}
          rowData={(row): Readonly<Record<`data-${string}`, string>> =>
            row.kind === "group" ? {} : { "data-symbol": row.item.symbol, "data-group": row.item.quadrant }
          }
          sort={sort}
          onSortChange={setSort}
          onRowClick={(row) => {
            if (row.kind === "item") onSelectSymbol(row.item.symbol);
          }}
          columns={[
            {
              key: "name",
              label: "종목",
              sortable: true,
              defaultSort: "asc",
              render: (row) => (
                <span className="phone-flow-name" data-symbol-name={row.kind === "item" ? "" : undefined}>
                  {row.kind === "group" ? row.label : row.item.name}
                </span>
              ),
            },
            {
              key: "whale",
              label: "고래 억",
              numeric: true,
              sortable: true,
              width: 70,
              render: (row) => (row.kind === "item" ? <FlowValue value={row.item.whaleNetEok} digits={1} /> : null),
            },
            {
              key: "program",
              label: "프로그램 억",
              numeric: true,
              sortable: true,
              width: 86,
              render: (row) => (row.kind === "item" ? <FlowValue value={row.item.programNetEok} digits={1} /> : null),
            },
            {
              key: "sum",
              label: "합계 억",
              numeric: true,
              sortable: true,
              width: 78,
              render: (row) =>
                row.kind === "item" ? <FlowValue value={row.item.whaleNetEok + row.item.programNetEok} digits={1} /> : null,
            },
          ]}
        />
      )}
    </section>
  );
});
