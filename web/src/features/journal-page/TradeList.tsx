import type { ReactNode } from "react";
import { SymbolMark } from "../list/SymbolMark";
import { SlidingPlate } from "../overlay/PagePlate";
import { Segmented } from "../ui/Segmented";
import { formatPct, formatWon, toneClass } from "./journalEngine";
import type { JournalQuickFilter, JournalSort, JournalTrade } from "./journalTypes";
import { SALE_STATUS_TEXT, type OpenSale, type SaleStatus } from "./realizedTrades";
import { openStatus, type SymbolRow } from "./symbolRows";

interface Props {
  readonly summary: ReactNode;
  readonly heldRows: readonly SymbolRow[];
  readonly heldNotice: string | null;
  readonly rows: readonly SymbolRow[];
  readonly saleStatusOf: (sale: OpenSale) => SaleStatus;
  readonly sort: JournalSort;
  readonly quick: JournalQuickFilter;
  readonly activeKey: string | null;
  readonly filtered: boolean;
  readonly syncing: boolean;
  readonly demoOffered: boolean;
  readonly reviewed: (trade: JournalTrade) => boolean;
  readonly onSort: (sort: JournalSort) => void;
  readonly onSelect: (row: SymbolRow) => void;
  readonly onClear: () => void;
  readonly onDemo: () => void;
}

const toned = (value: number): string => (toneClass(value) === "" ? "" : `jrn-${toneClass(value)}`);
const shares = (quantity: number): string => `${quantity.toLocaleString("ko-KR")}주`;

function SectionHead({ title, note, rows }: { readonly title: string; readonly note: string; readonly rows: readonly SymbolRow[] }) {
  const pnl = rows.reduce((sum, row) => sum + row.net, 0);
  return (
    <div className="jrn-grp" role="presentation">
      <span>{title}</span>
      <span>
        {`${note} `}
        <span className={toned(pnl)}>{`${formatWon(pnl)}원`}</span>
      </span>
    </div>
  );
}

function SymbolRowButton({ row, active, status, reviewed, onSelect }: {
  readonly row: SymbolRow;
  readonly active: boolean;
  readonly status: SaleStatus | null;
  readonly reviewed: (trade: JournalTrade) => boolean;
  readonly onSelect: (row: SymbolRow) => void;
}) {
  const { trades, sales, held } = row;
  const kind = held ? "held" : trades.length === 0 ? "sale" : "trade";
  const what = held
    ? `${shares(trades.reduce((sum, { qty }) => sum + qty, 0))} 보유`
    : trades.length === 0
      ? `${shares(sales.reduce((sum, { qty }) => sum + qty, 0))} 매도`
      : `${trades.length}번 매매`;
  return (
    <button
      type="button"
      role="option"
      className="jrn-row"
      aria-selected={active}
      data-testid={`journal-${kind}-row-${row.code}`}
      data-group-key={row.key}
      data-group-count={trades.length}
      data-unreviewed={trades.some((trade) => !reviewed(trade)) ? "" : undefined}
      onClick={() => onSelect(row)}
    >
      <span className="jrn-r-mark">
        <SymbolMark code={row.code} name={row.name} size="result" />
      </span>
      <span className="jrn-r-title">
        <span className="jrn-r-name" title={row.name}>{row.name}</span>
      </span>
      <span className={`jrn-r-pnl ${toned(row.net)}`}>{formatWon(row.net)}</span>
      <span className="jrn-r-meta">
        <span>{what}</span>
        {status !== null && <span>{SALE_STATUS_TEXT[status]}</span>}
      </span>
      <span className={`jrn-r-ret ${toned(row.retPct)}`}>{formatPct(row.retPct)}</span>
    </button>
  );
}

export function TradeList({
  summary,
  heldRows,
  heldNotice,
  rows,
  saleStatusOf,
  sort,
  quick,
  activeKey,
  filtered,
  syncing,
  demoOffered,
  reviewed,
  onSort,
  onSelect,
  onClear,
  onDemo,
}: Props) {
  const rowButton = (row: SymbolRow) => (
    <SymbolRowButton
      key={row.key}
      row={row}
      active={activeKey === row.key}
      status={openStatus(row.sales.map(saleStatusOf))}
      reviewed={reviewed}
      onSelect={onSelect}
    />
  );
  return (
    <aside className="jrn-list-col">
      {summary}
      <div className="jrn-list-top">
        <span className="jrn-list-count" data-testid="journal-list-count">{`${rows.length}종목`}</span>
        {heldRows.length > 0 && <span className="jrn-list-held" data-testid="journal-held-count">{`보유 중 ${heldRows.length}종목`}</span>}
        <Segmented
          label="정렬"
          mode="pressed"
          size="sm"
          value={sort}
          options={[
            { value: "time", label: "최근" },
            { value: "pnl", label: "손익" },
            { value: "ret", label: "수익률" },
          ]}
          onChange={onSort}
        />
      </div>
      <div className="jrn-rows" role="listbox" aria-label="매매 목록">
        <SlidingPlate soft />
        {heldNotice !== null && <p className="jrn-held-failed" role="status">{heldNotice}</p>}
        {heldRows.length > 0 && <SectionHead title="보유 중" note="평가손익" rows={heldRows} />}
        {heldRows.map(rowButton)}
        {heldRows.length > 0 && rows.length > 0 && <SectionHead title="판 종목" note="실현손익" rows={rows} />}
        {rows.map(rowButton)}
        {rows.length === 0 && heldRows.length === 0 && (heldNotice === null || filtered || syncing) && (
          <div className="jrn-empty" data-testid="journal-empty-state">
            <p>
              {syncing
                ? "체결 내역을 불러오는 중입니다"
                : quick === "unreviewed"
                  ? "이 기간의 매매는 모두 복기했습니다"
                  : filtered
                    ? "조건에 맞는 거래가 없습니다"
                    : "이 기간에는 매매한 거래가 없습니다"}
            </p>
            <div className="jrn-empty-actions">
              {filtered ? (
                <button type="button" className="jrn-route-btn" onClick={onClear}>
                  조건 지우기
                </button>
              ) : (
                demoOffered && (
                  <button type="button" className="jrn-route-btn jrn-route-primary" data-testid="journal-enable-demo" onClick={onDemo}>
                    예시 데이터 체험
                  </button>
                )
              )}
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}
