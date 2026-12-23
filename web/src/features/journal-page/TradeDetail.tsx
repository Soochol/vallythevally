import { SymbolMark } from "../list/SymbolMark";
import { Segmented } from "../ui/Segmented";
import {
  DOW_KO,
  dayOfWeek,
  formatCompactWon,
  formatHoldDuration,
  formatMinutes,
  formatPct,
  formatWon,
  toneClass,
} from "./journalEngine";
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

function sentence(trade: JournalTrade | null, group: JournalSymbolGroup): string {
  if (trade === null) return `${dayText(group.day)}에 ${group.trades.length}번 매매했습니다`;
  const bought = `${dayText(trade.entryDay)} ${DOW_KO[dayOfWeek(trade.entryDay)]} ${formatMinutes(trade.entryMin)}에 사서`;
  return trade.swing
    ? `${bought} ${dayText(trade.exitDay)} ${formatMinutes(trade.exitMin)}에 팔았습니다`
    : `${bought} ${formatHoldDuration(trade)} 뒤 팔았습니다`;
}

export function TradeDetailHead({ group, trade, totals, tf, onTf, position }: {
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
            <b className="page-section-title" data-testid="journal-detail-name">{group.name}</b>
            <span className="jrn-code">{nxt ? `${group.code} NXT` : group.code}</span>
          </div>
          <p className="jrn-d-sentence">{sentence(trade, group)}</p>
        </div>
      </div>
      <div className="jrn-d-head-right">
        <div className="jrn-d-result">
          <div className="jrn-d-pnl-pair">
            <b className={toned(totals.net)}>{`${formatWon(totals.net)}원`}</b>
            <span className={toned(totals.retPct)}>{formatPct(totals.retPct)}</span>
          </div>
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

export function TradeFacts({ group, trade, totals }: { group: JournalSymbolGroup; trade: JournalTrade | null; totals: DetailTotals }) {
  return (
    <dl className="jrn-d-stats">
      <div>
        <dt>평균 매수가, 판 값</dt>
        <dd>{`${formatWon(totals.avgBuy, false)}원, ${formatWon(totals.avgSell, false)}원`}</dd>
      </div>
      <div>
        <dt>수량, 산 금액</dt>
        <dd>{`${totals.qty.toLocaleString("ko-KR")}주, ${formatCompactWon(totals.buyAmt, false)}원`}</dd>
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
        <div>
          <dt>보유 중 최저, 최고</dt>
          <dd>
            {trade.measuredExcursion ? (
              <>
                <span className="jrn-dn">{formatPct(trade.mae)}</span>
                {", "}
                <span className="jrn-up">{formatPct(trade.mfe)}</span>
              </>
            ) : (
              "—"
            )}
          </dd>
        </div>
      )}
      <div>
        <dt>비용</dt>
        <dd>{`${formatWon(totals.cost, false)}원`}</dd>
      </div>
    </dl>
  );
}
