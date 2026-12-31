import { SymbolMark } from "../list/SymbolMark";
import { compactWonAmount, DOW_KO, dayOfWeek, formatPct, formatWon, toneClass } from "./journalEngine";
import { salePnl, saleRetPct, type OpenSale, type SaleStatus } from "./realizedTrades";

const STATUS_SENTENCE: Record<SaleStatus, string> = {
  receiving: "체결 내역을 불러오는 중입니다",
  unasked: "체결 내역을 받으면 차트에 산 자리와 판 자리가 보입니다",
  failed: "체결 내역을 불러오지 못했습니다",
  unavailable: "오래되어 체결 내역을 받을 수 없습니다. 손익은 증권사가 준 값입니다",
  unmatched: "받은 체결에 산 기록이 없어 거래로 묶지 않았습니다. 손익은 증권사가 준 값입니다",
};

const toned = (value: number): string => (toneClass(value) === "" ? "" : `jrn-${toneClass(value)}`);

interface Props {
  readonly sale: OpenSale;
  readonly status: SaleStatus;
  readonly afterCost: boolean;
  readonly onAsk: (key: string) => void;
}

export function SaleDetail({ sale, status, afterCost, onAsk }: Props) {
  const [, month, date] = sale.day.split("-").map(Number);
  const pnl = salePnl(sale, afterCost);
  const ret = saleRetPct(sale, afterCost);
  return (
    <>
      <div className="jrn-d-head" data-testid="journal-sale-detail">
        <div className="jrn-d-symbol">
          <SymbolMark code={sale.code} name={sale.name} />
          <div>
            <div className="jrn-d-title">
              <b className="page-section-title" data-testid="journal-detail-name">{sale.name}</b>
              <span className="jrn-code">{sale.code}</span>
            </div>
            <p className="jrn-d-sentence">{`${month}월 ${date}일 ${DOW_KO[dayOfWeek(sale.day)]}에 팔았습니다`}</p>
          </div>
        </div>
        <div className="jrn-d-pnl-pair">
          <b className={toned(pnl)}>{`${formatWon(pnl)}원`}</b>
          <span className={toned(ret)}>{formatPct(ret)}</span>
        </div>
      </div>
      <dl className="jrn-d-stats">
        <div>
          <dt>평균 매수가, 판 값</dt>
          <dd>{`${formatWon(sale.buyAmt / sale.qty, false)}원, ${formatWon(sale.sellAmt / sale.qty, false)}원`}</dd>
        </div>
        <div>
          <dt>수량, 산 금액</dt>
          <dd>{`${sale.qty.toLocaleString("ko-KR")}주, ${compactWonAmount(sale.buyAmt)}`}</dd>
        </div>
        <div>
          <dt>비용</dt>
          <dd>{`${formatWon(sale.fee + sale.tax, false)}원`}</dd>
        </div>
      </dl>
      <div className="jrn-detail-empty" role="status">
        <span>{STATUS_SENTENCE[status]}</span>
        {status === "unasked" && (
          <button type="button" className="jrn-route-btn" data-testid="journal-sale-ask" onClick={() => onAsk(sale.key)}>
            이 거래의 체결 받기
          </button>
        )}
      </div>
    </>
  );
}
