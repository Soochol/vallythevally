import { useQueries } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { etfFundQuery } from "../../../api/etf";
import type { EtfFundSummary } from "../../../api/generated/EtfFundSummary";
import { useSelectionStore } from "../../../stores/selection";
import { CloseIcon } from "../../../ui/icons";
import { SymbolMark } from "../../list/SymbolMark";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import { Field } from "../../ui/Field";
import { signedText, toneOf } from "./etfText";
import { type BundledFund, heldStocks, keepBundle, MAX_BUNDLE_FUNDS, MAX_BUNDLE_MANWON, readBundle } from "./fundBundle";
import { FundPicker } from "./FundPicker";
import type { FundFigures } from "./fundSearch";
import { PageBlock } from "./PageBlock";
import { useDayRates } from "./useDayRates";
import { TipRow, TipTitle } from "../../overlay/TipContent";
import { usePointerTip } from "../../overlay/usePointerTip";

const FIRST_MANWON = 100;
const SHOWN_STOCKS = 12;
const TOP_STOCKS = 5;

const manwonText = (manwon: number): string => `${manwon >= 10 || manwon === 0 ? Math.round(manwon).toLocaleString("ko-KR") : manwon.toFixed(1)}만원`;

export function BundleSection({ funds, figures }: { funds: readonly EtfFundSummary[]; figures: FundFigures }) {
  const [bundle, setBundle] = useState(readBundle);
  const [picking, setPicking] = useState(false);
  const { tip, showTip, hideTip } = usePointerTip();
  const showToast = useSelectionStore((s) => s.showToast);
  const byCode = useMemo(() => new Map(funds.map((fund) => [fund.code, fund])), [funds]);
  const known = useMemo(() => bundle.filter(({ code }) => byCode.has(code)), [bundle, byCode]);
  const details = useQueries({ queries: known.map(({ code }) => etfFundQuery(code)) });
  const { rates, dayName } = useDayRates(useMemo(() => known.map(({ code }) => code), [known]));
  const holdingsOf = new Map(details.flatMap(({ data }) => (data === undefined ? [] : [[data.fund.code, data.holdings] as const])));
  const failed = details.filter((detail) => detail.isError && detail.data === undefined);
  const waiting = failed.length === 0 && holdingsOf.size < known.length;
  const stocks = heldStocks(known, holdingsOf);
  const total = known.reduce((sum, { manwon }) => sum + manwon, 0);
  const topShare = total === 0 ? 0 : (stocks.slice(0, TOP_STOCKS).reduce((sum, stock) => sum + stock.manwon, 0) / total) * 100;
  const rated = known.length > 0 && known.every(({ code }) => rates.has(code));
  const dayGain = known.reduce((sum, { code, manwon }) => sum + (manwon * (rates.get(code) ?? 0)) / 100, 0);
  const [largest] = stocks;

  const change = (next: readonly BundledFund[]) => {
    setBundle(next);
    if (!keepBundle(next)) showToast("이 브라우저에 ETF 묶음을 저장하지 못했습니다");
  };
  const changeAmount = (code: string, text: string) => change(known.map((entry) => (entry.code === code ? { code, manwon: Math.min(MAX_BUNDLE_MANWON, Number(text.replace(/\D/g, ""))) } : entry)));

  return (
    <PageBlock
      name="내 ETF 뜯어보기"
      headline={largest === undefined || waiting || failed.length > 0 ? null : `${manwonText(total)} 가운데 ${manwonText(largest.manwon)}이 ${largest.name}입니다`}
      lead={known.length === 0 ? "ETF를 넣으면 실제로 어떤 종목을 얼마나 가진 셈인지 보입니다." : undefined}
      actions={<button type="button" className="btn" disabled={known.length >= MAX_BUNDLE_FUNDS} onClick={() => setPicking(true)}>ETF 더하기</button>}
    >
      {known.length > 0 && (
        <div className="eb-bundle">
          <div>
            <ul className="eb-bundle-funds" aria-label="뜯어볼 ETF">
              {known.map(({ code, manwon }, index) => {
                const name = byCode.get(code)!.name;
                return (
                  <li key={code}>
                    <i className="eb-series" data-series={index + 1} />
                    <span className="eb-row-name">{name}</span>
                    <Field label={`${name} 금액(만원)`} inputMode="numeric" value={manwon.toLocaleString("ko-KR")} onChange={(event) => changeAmount(code, event.target.value)} />
                    <span className="eb-hint">만원</span>
                    <button type="button" className="icon-btn" aria-label={`${name} 빼기`} onClick={() => change(known.filter((entry) => entry.code !== code))}><CloseIcon size={12} /></button>
                  </li>
                );
              })}
            </ul>
            <dl className="eb-money">
              <div><dt>모두 더하면</dt><dd>{stocks.length}종목</dd></div>
              <div><dt>상위 {TOP_STOCKS}종목 비중</dt><dd>{topShare.toFixed(0)}%</dd></div>
              <div><dt>{dayName} 손익</dt><dd data-tone={rated ? toneOf(dayGain) : undefined}>{rated ? `${signedText(dayGain, 1)}만원` : "자료 없음"}</dd></div>
            </dl>
          </div>
          <div role="group" aria-label="실제로 가진 종목">
            {failed.length > 0 ? (
              <ErrorState message="ETF 구성을 받지 못했습니다" retry={() => failed.forEach((detail) => void detail.refetch())} />
            ) : waiting ? (
              <Skeleton label="ETF 구성을 불러오는 중" shape="row" rows={SHOWN_STOCKS} />
            ) : largest === undefined ? (
              <EmptyState title="금액을 넣으면 종목마다 얼마인지 나옵니다" />
            ) : (
              stocks.slice(0, SHOWN_STOCKS).map((stock) => (
                <div
                  key={stock.code}
                  className="eb-row"
                  data-shape="held"
                  onPointerMove={(event) => showTip(event, `${stock.code}/${total}`, () => <><TipTitle>{stock.name}</TipTitle>{known.map(({ code }, index) => stock.byFund[index]! > 0 && <TipRow key={code} name={byCode.get(code)!.name}>{manwonText(stock.byFund[index]!)}</TipRow>)}</>)}
                  onPointerLeave={hideTip}
                >
                  <SymbolMark code={stock.code} name={stock.name} size="result" />
                  <span className="eb-row-name">{stock.name}</span>
                  <span className="eb-held" aria-hidden="true" style={{ width: `${(stock.manwon / largest.manwon) * 100}%` }}>
                    {stock.byFund.map((won, index) => won > 0 && <i key={known[index]!.code} className="eb-series" data-series={index + 1} style={{ flexGrow: won }} />)}
                  </span>
                  <span className="eb-row-value">{manwonText(stock.manwon)}</span>
                  <span className="eb-row-value"><b>{((stock.manwon / total) * 100).toFixed(1)}%</b></span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
      {picking && (
        <FundPicker
          funds={funds.filter((fund) => known.every(({ code }) => code !== fund.code))}
          figures={figures}
          title="뜯어볼 ETF"
          onPick={(code) => {
            setPicking(false);
            change([...known, { code, manwon: FIRST_MANWON }]);
          }}
          onClose={() => setPicking(false)}
        />
      )}
      {tip}
    </PageBlock>
  );
}
