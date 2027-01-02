import { useMemo, useState } from "react";
import type { EtfChangeRow } from "../../api/generated/EtfChangeRow";
import type { EtfHolding } from "../../api/generated/EtfHolding";
import type { EtfMaState } from "../../api/generated/EtfMaState";
import type { EtfMaStates } from "../../api/generated/EtfMaStates";
import { PhoneTable, type PhoneTableSort } from "../phone-ui";
import { formatPercent, maAlignedCount, type RankedHolding } from "./etfModel";
import { EtfName, QuantityChange, tableSortOf } from "./PhoneEtfCells";
import { type SortState, sortRows } from "./tableSort";

const MA_PERIODS = [20, 60, 120] as const;
const STATE_LABEL: Record<EtfMaState, string> = { above: "상회", equal: "일치", below: "하회" };
const STATE_GLYPH: Record<EtfMaState, string> = { above: "▲", equal: "–", below: "▼" };
const VISIBLE_ROWS = 20;

type HoldingColumnKey = "name" | "weight" | "cumulative" | "change";
type Holding = RankedHolding<EtfHolding>;

function MaMark({ period, state }: { period: (typeof MA_PERIODS)[number]; state: EtfMaState | null }) {
  if (state === null) return <span className="etf-ma-slot" data-state="none" />;
  return (
    <span
      className="etf-ma-slot etf-ma-dot"
      data-state={state}
      role="img"
      aria-label={`${period}일선 ${STATE_LABEL[state]}`}
      title={`${period}일선 ${STATE_LABEL[state]}`}
    >
      {STATE_GLYPH[state]}
    </span>
  );
}

export function MaMarks({ ma }: { ma: EtfMaStates }) {
  return (
    <>
      <MaMark period={20} state={ma.ma20} />
      <MaMark period={60} state={ma.ma60} />
      <MaMark period={120} state={ma.ma120} />
    </>
  );
}

interface HoldingsTableProps {
  ranked: readonly Holding[];
  changesByCode: ReadonlyMap<string, EtfChangeRow>;
  initialSort: SortState | null;
  onReverseStock: (code: string) => void;
}

export function HoldingsTable({ ranked, changesByCode, initialSort, onReverseStock }: HoldingsTableProps) {
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState("");
  const [alignedOnly, setAlignedOnly] = useState(false);
  const [sort, setSort] = useState<PhoneTableSort<HoldingColumnKey> | null>(() => tableSortOf(initialSort));

  const normalizedQuery = query.trim().toLowerCase();
  const filtered = useMemo(
    () =>
      ranked.filter(({ holding }) => {
        if (alignedOnly && maAlignedCount(holding.ma) !== 3) return false;
        if (normalizedQuery === "") return true;
        return holding.name.toLowerCase().includes(normalizedQuery) || holding.code.toLowerCase().includes(normalizedQuery);
      }),
    [ranked, alignedOnly, normalizedQuery],
  );
  const sorted = useMemo(
    () =>
      sortRows(filtered, sort === null ? null : { key: sort.key, descending: sort.direction === "desc" }, {
        name: (item) => item.holding.name,
        weight: (item) => item.holding.weightBps,
        cumulative: (item) => item.cumulativeBps,
        change: (item) => changesByCode.get(item.holding.code)?.realChange ?? null,
      }),
    [filtered, sort, changesByCode],
  );
  const isFiltered = alignedOnly || normalizedQuery !== "";
  const shown = all || isFiltered ? sorted : sorted.slice(0, VISIBLE_ROWS);

  return (
    <>
      <div className="phone-etf-table-tools">
        <input
          type="search"
          className="phone-etf-search-input"
          aria-label="구성 종목 필터"
          placeholder="종목 이름·코드"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <button
          type="button"
          className="phone-etf-chip-btn"
          aria-pressed={alignedOnly}
          onClick={() => setAlignedOnly(!alignedOnly)}
        >
          이평선 정배열만
        </button>
      </div>
      <PhoneTable<Holding, HoldingColumnKey>
        flow
        density="compact"
        className="phone-etf-table"
        ariaLabel="구성 종목 목록"
        emptyTitle="조건에 맞는 종목이 없습니다"
        rows={shown}
        getRowKey={({ holding }) => holding.code}
        rowData={({ holding }) => ({ "data-code": holding.code })}
        sort={sort}
        onSortChange={setSort}
        onRowClick={({ holding }) => onReverseStock(holding.code)}
        columns={[
          { key: "name", label: "종목", sortable: true, defaultSort: "asc", render: ({ holding }) => <EtfName name={holding.name} action="담은 ETF 보기" /> },
          { key: "weight", label: "비중", numeric: true, sortable: true, width: 70, render: ({ holding }) => formatPercent(holding.weightBps) },
          { key: "cumulative", label: "누적", numeric: true, sortable: true, width: 70, render: ({ cumulativeBps }) => formatPercent(cumulativeBps) },
          {
            key: "change",
            label: "수량 변화",
            numeric: true,
            sortable: true,
            width: 82,
            render: ({ holding }) => {
              const row = changesByCode.get(holding.code);
              return <QuantityChange row={row?.kind} change={row?.realChange ?? null} />;
            },
          },
        ]}
      />
      {!isFiltered && sorted.length > VISIBLE_ROWS && (
        <button type="button" className="phone-etf-btn" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? `상위 ${VISIBLE_ROWS}개만 보기` : `모두 보기 (${sorted.length}개)`}
        </button>
      )}
    </>
  );
}
