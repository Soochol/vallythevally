import { useMemo, useState } from "react";
import type { EtfChangeRow } from "../../api/generated/EtfChangeRow";
import type { EtfHolding } from "../../api/generated/EtfHolding";
import type { EtfMaState } from "../../api/generated/EtfMaState";
import type { EtfMaStates } from "../../api/generated/EtfMaStates";
import { Badge } from "../ui/Badge";
import { Chip } from "../ui/Chip";
import { Field } from "../ui/Field";
import { formatPercent, formatRealChange, maAlignedCount, type RankedHolding } from "./etfModel";
import { type SortState, sortRows } from "./tableSort";

const MA_PERIODS = [20, 60, 120] as const;
const STATE_LABEL: Record<EtfMaState, string> = { above: "상회", equal: "일치", below: "하회" };
const STATE_GLYPH: Record<EtfMaState, string> = { above: "▲", equal: "–", below: "▼" };
const VISIBLE_ROWS = 20;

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

export function MaLegend() {
  return (
    <p className="etf-ma-legend">
      <span>이평선 20·60·120일선</span>
      <span data-state="above">▲ 위</span>
      <span data-state="below">▼ 아래</span>
      <span data-state="equal">– 같음</span>
    </p>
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

function FlowBadge({ row }: { row: EtfChangeRow | undefined }) {
  if (row === undefined) return <span className="etf-muted">-</span>;
  if (row.kind === "added") return <Badge tone="accent">편입</Badge>;
  if (row.kind === "removed") return <Badge tone="warning">편출</Badge>;
  if (row.kind === "increased" && row.realChange !== null) {
    return <span className="etf-flow-up">{formatRealChange(row.realChange)}</span>;
  }
  if (row.kind === "decreased" && row.realChange !== null) {
    return <span className="etf-flow-down">{formatRealChange(row.realChange)}</span>;
  }
  return <span className="etf-muted">유지</span>;
}

interface HoldingsTableProps {
  ranked: readonly RankedHolding<EtfHolding>[];
  changesByCode?: ReadonlyMap<string, EtfChangeRow>;
  sort?: SortState | null;
  onReverseStock: (code: string) => void;
}

export function HoldingsTable({
  ranked,
  changesByCode,
  sort = null,
  onReverseStock,
}: HoldingsTableProps) {
  const [all, setAll] = useState(false);
  const [query, setQuery] = useState("");
  const [alignedOnly, setAlignedOnly] = useState(false);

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
      sortRows(filtered, sort, {
        name: (item) => item.holding.name,
        weight: (item) => item.holding.weightBps,
        cumulative: (item) => item.cumulativeBps,
        change: (item) => changesByCode?.get(item.holding.code)?.realChange ?? null,
        ma: (item) => maAlignedCount(item.holding.ma),
      }),
    [filtered, sort, changesByCode],
  );
  const isFiltered = alignedOnly || normalizedQuery !== "";
  const shown = all || isFiltered ? sorted : sorted.slice(0, VISIBLE_ROWS);
  const showFlow = changesByCode !== undefined && changesByCode.size > 0;

  return (
    <div className="etf-table-wrap">
      <div className="etf-table-tools">
        <div className="etf-sr-label etf-inline-search-wrap">
          <Field
            type="search"
            label="구성 종목 필터"
            aria-label="구성 종목 필터"
            className="etf-inline-search"
            placeholder="종목 이름·코드 필터"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <Chip pressed={alignedOnly} onPressedChange={setAlignedOnly}>
          정배열 3▲만
        </Chip>
        <MaLegend />
      </div>
      <ul className="etf-holdings-list" aria-label="구성 종목 목록">
        {shown.length === 0 ? (
          <li className="etf-holdings-empty">조건에 맞는 종목이 없습니다</li>
        ) : (
          shown.map(({ holding, rank, cumulativeBps }) => (
            <li
              key={holding.code}
              className="etf-holding-row"
              data-code={holding.code}
            >
              <button
                type="button"
                className="phone-etf-holding-btn"
                aria-label={`${holding.name} 담은 ETF 보기`}
                onClick={() => onReverseStock(holding.code)}
              >
                <span className="phone-etf-row-main">
                  <span className="phone-etf-row-title">
                    <span className="etf-rank etf-num">{rank}</span> {holding.name}
                  </span>
                  <span className="phone-etf-row-sub">
                    <span className="etf-row-code">{holding.code}</span>
                    <span className="etf-cumulative etf-num">누적 {formatPercent(cumulativeBps)}</span>
                    <span className="etf-ma-cell">
                      <MaMarks ma={holding.ma} />
                    </span>
                  </span>
                </span>
                <span className="phone-etf-row-side">
                  <span className="phone-etf-row-val">{formatPercent(holding.weightBps)}</span>
                  {showFlow && <FlowBadge row={changesByCode.get(holding.code)} />}
                </span>
              </button>
            </li>
          ))
        )}
      </ul>
      {!isFiltered && sorted.length > VISIBLE_ROWS && (
        <button type="button" className="btn etf-show-all" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? `상위 ${VISIBLE_ROWS}개만 보기` : `모두 보기 (${sorted.length}개)`}
        </button>
      )}
    </div>
  );
}
