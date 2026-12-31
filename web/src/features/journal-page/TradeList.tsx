import type { ReactNode } from "react";
import { SlidingPlate } from "../overlay/PagePlate";
import { Segmented } from "../ui/Segmented";
import {
  DOW_KO,
  dayOfWeek,
  dayShortLabel,
  formatHoldDuration,
  formatMinutes,
  formatPct,
  formatWon,
  toneClass,
} from "./journalEngine";
import { SymbolMark } from "../list/SymbolMark";
import { SALE_STATUS_TEXT, salePnl, saleRetPct, type JournalListRow, type OpenSale, type SaleStatus } from "./realizedTrades";
import { STYLE_SHORT, type JournalQuickFilter, type JournalSort, type JournalSymbolGroup, type JournalTrade } from "./journalTypes";

interface Props {
  readonly summary: ReactNode;
  readonly heldRows: readonly JournalListRow[];
  readonly heldNotice: string | null;
  readonly rows: readonly JournalListRow[];
  readonly saleStatusOf: (sale: OpenSale) => SaleStatus;
  readonly counting: boolean;
  readonly count: number;
  readonly sort: JournalSort;
  readonly quick: JournalQuickFilter;
  readonly activeKey: string | null;
  readonly showDayHeaders: boolean;
  readonly singleDay: boolean;
  readonly afterCost: boolean;
  readonly filtered: boolean;
  readonly syncing: boolean;
  readonly demoOffered: boolean;
  readonly reviewed: (trade: JournalTrade) => boolean;
  readonly onSort: (sort: JournalSort) => void;
  readonly onSelect: (group: JournalSymbolGroup) => void;
  readonly onSelectSale: (key: string) => void;
  readonly onClear: () => void;
  readonly onDemo: () => void;
}

const toned = (value: number): string => (toneClass(value) === "" ? "" : `jrn-${toneClass(value)}`);

function DayHeader({ day, pnl }: { readonly day: string; readonly pnl: number }) {
  const [, month, date] = day.split("-").map(Number);
  return (
    <div className="jrn-grp">
      <span>{`${month}월 ${date}일 ${DOW_KO[dayOfWeek(day)]}`}</span>
      <span className={toned(pnl)}>{`${formatWon(pnl)}원`}</span>
    </div>
  );
}

function SaleRow({ sale, status, prefixDay, active, afterCost, onSelect }: {
  readonly sale: OpenSale;
  readonly status: SaleStatus;
  readonly prefixDay: string;
  readonly active: boolean;
  readonly afterCost: boolean;
  readonly onSelect: (key: string) => void;
}) {
  const pnl = salePnl(sale, afterCost);
  const ret = saleRetPct(sale, afterCost);
  return (
    <button
      type="button"
      role="option"
      className="jrn-row"
      aria-selected={active}
      data-testid={`journal-sale-row-${sale.code}`}
      data-group-key={sale.key}
      onClick={() => onSelect(sale.key)}
    >
      <span className="jrn-r-mark">
        <SymbolMark code={sale.code} name={sale.name} size="result" />
      </span>
      <span className="jrn-r-title">
        <span className="jrn-r-name" title={sale.name}>{sale.name}</span>
      </span>
      <span className={`jrn-r-pnl ${toned(pnl)}`}>{formatWon(pnl)}</span>
      <span className="jrn-r-meta">
        <span>{`${prefixDay}${sale.qty.toLocaleString("ko-KR")}주 매도`}</span>
        <span>{SALE_STATUS_TEXT[status]}</span>
      </span>
      <span className={`jrn-r-ret ${toned(ret)}`}>{formatPct(ret)}</span>
    </button>
  );
}

function SectionHead({ title, note, pnl }: { readonly title: string; readonly note: string; readonly pnl: number }) {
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

function GroupRow({ group: g, dayShown, active, reviewed, onSelect }: {
  readonly group: JournalSymbolGroup;
  readonly dayShown: boolean;
  readonly active: boolean;
  readonly reviewed: (trade: JournalTrade) => boolean;
  readonly onSelect: (group: JournalSymbolGroup) => void;
}) {
  const isMulti = g.trades.length > 1;
  const single = g.trades[0]!;
  const badge = isMulti
    ? [g.hasNxt ? "NXT" : "", g.hasSwing ? "스윙" : ""].filter(Boolean).join(" · ")
    : [single.venue === "nxt" ? "NXT" : "", single.swing ? "스윙" : "", single.styleIdx !== 0 ? STYLE_SHORT[single.styleIdx] : ""]
        .filter(Boolean)
        .join(" · ");
  const held = single.held !== undefined;
  const prefixDay = !dayShown ? "" : `${dayShortLabel(g.day)} `;
  const span = held || single.swing
    ? null
    : isMulti
      ? ([g.earliestEntryMin, g.latestExitMin] as const)
      : ([single.entryMin, single.exitMin] as const);
  const when = held
    ? `${single.entryDay === single.exitDay ? prefixDay : `${dayShortLabel(single.entryDay)} `}${formatMinutes(single.entryMin)} 매수`
    : span === null
      ? `${dayShortLabel(single.entryDay)} → ${dayShortLabel(single.exitDay)}`
      : `${prefixDay}${formatMinutes(span[0])} → ${formatMinutes(span[1])}`;
  const more = held ? `${single.qty.toLocaleString("ko-KR")}주` : isMulti ? `${g.wins}승 ${g.losses}패` : formatHoldDuration(single);
  const whole = [g.name, when, more, badge].filter((part) => part !== "").join(" · ");
  const unreviewed = g.trades.some((trade) => !reviewed(trade));
  return (
    <button
      type="button"
      role="option"
      className="jrn-row"
      aria-selected={active}
      data-testid={`journal-${held ? "held" : "trade"}-row-${g.code}`}
      data-group-key={g.key}
      data-group-count={g.trades.length}
      data-unreviewed={unreviewed ? "" : undefined}
      title={whole}
      data-hover-tooltip=""
      onClick={() => onSelect(g)}
    >
      <span className="jrn-r-mark">
        <SymbolMark code={g.code} name={g.name} size="result" />
      </span>
      <span className="jrn-r-title">
        <span className="jrn-r-name">{g.name}</span>
        {isMulti && <span className="ui-badge jrn-cnt-pill" data-tone="accent">{`${g.trades.length}건`}</span>}
      </span>
      <span className={`jrn-r-pnl ${toned(g.net)}`}>{formatWon(g.net)}</span>
      <span className="jrn-r-meta">{when}</span>
      <span className={`jrn-r-ret ${toned(g.retPct)}`}>{formatPct(g.retPct)}</span>
    </button>
  );
}

export function TradeList({
  summary,
  heldRows,
  heldNotice,
  rows,
  saleStatusOf,
  counting,
  count,
  sort,
  quick,
  activeKey,
  showDayHeaders,
  singleDay,
  afterCost,
  filtered,
  syncing,
  demoOffered,
  reviewed,
  onSort,
  onSelect,
  onSelectSale,
  onClear,
  onDemo,
}: Props) {
  const daySums = new Map<string, number>();
  if (showDayHeaders) for (const row of rows) daySums.set(row.day, (daySums.get(row.day) ?? 0) + row.net);
  const heldNet = heldRows.reduce((sum, row) => sum + row.net, 0);
  const soldNet = rows.reduce((sum, row) => sum + row.net, 0);
  return (
    <aside className="jrn-list-col">
      {summary}
      <div className="jrn-list-top">
        <span className="jrn-list-count" data-testid="journal-list-count">{counting ? "거래" : `거래 ${count}건`}</span>
        {heldRows.length > 0 && <span className="jrn-list-held" data-testid="journal-held-count">{`보유 중 ${heldRows.length}건`}</span>}
        <Segmented
          label="정렬"
          mode="pressed"
          size="sm"
          value={sort}
          options={[
            { value: "time", label: "시간" },
            { value: "pnl", label: "손익" },
            { value: "ret", label: "수익률" },
          ]}
          onChange={onSort}
        />
      </div>
      <div className="jrn-rows" role="listbox" aria-label="매매 목록">
        <SlidingPlate soft />
        {heldNotice !== null && <p className="jrn-held-failed" role="status">{heldNotice}</p>}
        {heldRows.map((row, idx) => row.kind === "group" && (
          <div key={row.key}>
            {idx === 0 && <SectionHead title={`보유 중 ${heldRows.length}건`} note="평가손익" pnl={heldNet} />}
            <GroupRow group={row.group} dayShown={!singleDay} active={activeKey === row.key} {...{ reviewed, onSelect }} />
          </div>
        ))}
        {heldRows.length > 0 && rows.length > 0 && !showDayHeaders && (
          <SectionHead title={counting ? "판 거래" : `판 거래 ${count}건`} note="실현손익" pnl={soldNet} />
        )}
        {rows.length === 0 && (heldRows.length > 0 || (heldNotice !== null && !filtered && !syncing)) ? null : rows.length === 0 ? (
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
        ) : (
          rows.map((row, idx) => {
            const dayHeader = showDayHeaders && row.day !== rows[idx - 1]?.day && <DayHeader day={row.day} pnl={daySums.get(row.day) ?? 0} />;
            if (row.kind === "sale") {
              return (
                <div key={`sale:${row.key}`}>
                  {dayHeader}
                  <SaleRow
                    sale={row.sale}
                    status={saleStatusOf(row.sale)}
                    prefixDay={showDayHeaders || singleDay ? "" : `${dayShortLabel(row.day)} `}
                    active={activeKey === `sale:${row.key}`}
                    afterCost={afterCost}
                    onSelect={onSelectSale}
                  />
                </div>
              );
            }
            return (
              <div key={row.key}>
                {dayHeader}
                <GroupRow group={row.group} dayShown={!showDayHeaders && !singleDay} active={activeKey === row.key} {...{ reviewed, onSelect }} />
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
