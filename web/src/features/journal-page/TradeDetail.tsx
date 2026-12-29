import { SymbolMark } from "../list/SymbolMark";
import { Segmented } from "../ui/Segmented";
import { DOW_KO, dayOfWeek, dayShortLabel, formatHoldDuration, formatMinutes, formatPct, formatWon, toneClass, compactWonAmount } from "./journalEngine";
import { JOURNAL_TFS, type JournalSymbolGroup, type JournalTf, type JournalTrade } from "./journalTypes";

export interface DetailTotals {
  readonly net: number;
  readonly retPct: number;
  readonly avgBuy: number;
  readonly avgSell: number;
  readonly qty: number;
  readonly buyAmt: number;
  readonly cost: number;
  readonly buyCount: number;
  readonly sellCount: number;
}

export interface TradePosition {
  readonly index: number;
  readonly count: number;
  readonly onStep: (step: -1 | 1) => void;
}

const dayText = (day: string): string => {
  const [, month, date] = day.split("-").map(Number);
  return `${month}월 ${date}일`;
};

const toned = (value: number): string => (toneClass(value) === "" ? "" : `jrn-${toneClass(value)}`);

function timeline(trade: JournalTrade | null, group: JournalSymbolGroup, sold: boolean, soldAlongside: number, singleDay: boolean): string {
  if (trade === null) return `${singleDay ? "" : `${dayText(group.day)} · `}${group.trades.length}번 매매`;
  const boughtAt = `${dayText(trade.entryDay)} ${DOW_KO[dayOfWeek(trade.entryDay)]} ${formatMinutes(trade.entryMin)}`;
  if (!sold) return `${boughtAt} 매수`;
  if (trade.held !== undefined) {
    const holding = `${boughtAt} 매수 · ${trade.qty.toLocaleString("ko-KR")}주 보유`;
    return soldAlongside > 0 ? `${holding} · ${soldAlongside.toLocaleString("ko-KR")}주 매도` : holding;
  }
  if (trade.swing) return `${dayShortLabel(trade.entryDay)} ${formatMinutes(trade.entryMin)} → ${dayShortLabel(trade.exitDay)} ${formatMinutes(trade.exitMin)}`;
  return `${singleDay ? "" : `${dayShortLabel(trade.entryDay)} `}${formatMinutes(trade.entryMin)}–${formatMinutes(trade.exitMin)} · ${formatHoldDuration(trade)}`;
}

export function TradeDetailHead({ group, trade, totals, tf, onTf, position, sold, soldAlongside, singleDay }: {
  sold: boolean;
  soldAlongside: number;
  singleDay: boolean;
  group: JournalSymbolGroup;
  trade: JournalTrade | null;
  totals: DetailTotals;
  tf: JournalTf;
  onTf(tf: JournalTf): void;
  position: TradePosition | null;
}) {
  const nxt = trade === null ? group.hasNxt : trade.venue === "nxt";
  return (
    <div className="jrn-d-head">
      <div className="jrn-d-symbol">
        <SymbolMark code={group.code} name={group.name} />
        <div>
          <div className="jrn-d-title">
            <b className="page-section-title" data-testid="journal-detail-name" title={nxt ? `${group.code} NXT` : group.code} data-hover-tooltip="">{group.name}</b>
          </div>
          <p className="jrn-d-sentence">{timeline(trade, group, sold, soldAlongside, singleDay)}</p>
        </div>
      </div>
      <div className="jrn-d-head-right">
        <div className="jrn-d-result">
          {sold && (
            <div className="jrn-d-pnl-pair">
              <b className={toned(totals.net)}>{`${formatWon(totals.net)}원`}</b>
              <span className={toned(totals.retPct)}>{formatPct(totals.retPct)}</span>
            </div>
          )}
          {sold && trade?.held !== undefined && <small className="jrn-mute">평가손익</small>}
          {position !== null && (
            <div className="jrn-d-position" role="group" aria-label="거래 이동">
              <button type="button" className="jrn-icon-btn" aria-label="이전 거래" disabled={position.index === 0} onClick={() => position.onStep(-1)}>‹</button>
              <span>{`${position.index + 1} / ${position.count}`}</span>
              <button type="button" className="jrn-icon-btn" aria-label="다음 거래" disabled={position.index === position.count - 1} onClick={() => position.onStep(1)}>›</button>
            </div>
          )}
        </div>
        <Segmented label="봉 주기" mode="pressed" size="sm" value={tf} options={JOURNAL_TFS.map(({ tf: value, label }) => ({ value, label }))} onChange={onTf} />
      </div>
    </div>
  );
}

function AfterBuy({ trade }: { trade: JournalTrade }) {
  if (trade.afterBuy === null) return null;
  return (
    <div title="산 뒤 5분 최저 · 최고" data-hover-tooltip="">
      <dt>산 뒤 5분</dt>
      <dd>
        <span className="jrn-dn">{formatPct(trade.afterBuy.low)}</span>
        <i>·</i>
        <span className="jrn-up">{formatPct(trade.afterBuy.high)}</span>
      </dd>
    </div>
  );
}

export function TradeFacts({ group, trade, totals, unsold, afterBuySeen }: {
  group: JournalSymbolGroup;
  trade: JournalTrade | null;
  totals: DetailTotals;
  unsold: JournalTrade | null;
  afterBuySeen: boolean;
}) {
  return (
    <dl className="jrn-d-drop" data-testid="journal-detail-facts">
      <div title={unsold === null ? trade?.held === undefined ? "평균 매수가 → 판 값" : "평균 매수가 → 지금 가격" : "평균 매수가"} data-hover-tooltip="">
        <dt>가격</dt>
        <dd>
          {formatWon((unsold ?? totals).avgBuy, false)}
          {unsold === null && (
            <>
              <i>→</i>
              {formatWon(totals.avgSell, false)}
            </>
          )}
        </dd>
      </div>
      <div title="수량 · 산 금액" data-hover-tooltip="">
        <dt>수량</dt>
        <dd>
          {`${(unsold ?? totals).qty.toLocaleString("ko-KR")}주`}
          <i>·</i>
          {compactWonAmount((unsold ?? totals).buyAmt)}
        </dd>
      </div>
      {trade === null ? (
        <>
          <div>
            <dt>승패</dt>
            <dd>{`${group.wins}승 ${group.losses}패`}</dd>
          </div>
          <div>
            <dt>체결</dt>
            <dd>{`매수 ${totals.buyCount} · 매도 ${totals.sellCount}`}</dd>
          </div>
        </>
      ) : (
        afterBuySeen && <AfterBuy trade={trade} />
      )}
      {unsold === null && trade?.held === undefined && (
        <div>
          <dt>비용</dt>
          <dd>{`${formatWon(totals.cost, false)}원`}</dd>
        </div>
      )}
    </dl>
  );
}
