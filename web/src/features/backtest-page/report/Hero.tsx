import type { BacktestMetrics } from "../../../api/generated/BacktestMetrics";
import type { BacktestResult } from "../../../api/generated/BacktestResult";
import { direction, formatPoints, kpiChanges, kpis } from "../compare";
import { hasNoTrades, spanText } from "./headline";
import { percentText, signedPercentText } from "./wording";

function Against({ result }: { result: BacktestResult }) {
  const span = spanText(result.firstDay, result.lastDay);
  const excess = result.benchmark && Number.isFinite(result.benchmark.excessReturn) ? result.benchmark.excessReturn : null;
  return (
    <p className="bt-headline-lead">
      {span}
      {span !== null && excess !== null && ", "}
      {result.benchmark && excess !== null && (
        <>
          {result.benchmark.name}보다{" "}
          <span className="bt-num" data-dir={direction(excess)}>
            {formatPoints(excess)}
          </span>
        </>
      )}
    </p>
  );
}

function figuresOf({ metrics }: BacktestResult) {
  const { cagr, maxDrawdown, positions, positionWinRate } = metrics;
  return [
    { name: "한 해", text: cagr === null || !Number.isFinite(cagr) ? "–" : signedPercentText(cagr), dir: direction(cagr) },
    { name: "최대 낙폭", text: maxDrawdown > 0 ? percentText(maxDrawdown) : "0%", dir: undefined },
    { name: "승률", text: positionWinRate === null ? "–" : `${Math.round(positionWinRate * 100)}%`, dir: undefined },
    { name: "매매", text: `${positions.toLocaleString("ko-KR")}번`, dir: undefined },
  ];
}

export function Hero({ result, base, stale, onAllMetrics }: { result: BacktestResult; base: BacktestMetrics | null; stale: boolean; onAllMetrics: () => void }) {
  const idle = hasNoTrades(result);
  const changes = base && !idle ? kpiChanges(base, result.metrics) : null;
  const total = result.metrics.totalReturn;
  return (
    <div className="bt-headline" data-stale={stale ? "" : undefined}>
      {stale && <p className="bt-stale-tag">고치기 전 결과</p>}
      {idle ? (
        <>
          <h2 className="bt-headline-title">살 조건이 한 번도 맞지 않았습니다</h2>
          <p className="bt-headline-lead">조건을 하나씩 빼거나 숫자를 느슨하게 바꿔 보세요.</p>
        </>
      ) : (
        <>
          <h2 className="bt-headline-title bt-headline-total bt-num" data-dir={direction(total)} aria-label={`총수익률 ${signedPercentText(total)}`}>
            {signedPercentText(total)}
          </h2>
          <Against result={result} />
          <dl className="bt-figures" aria-label="핵심 지표">
            {figuresOf(result).map((figure) => (
              <div key={figure.name}>
                <dt>{figure.name}</dt>
                <dd className="bt-num" data-dir={figure.dir}>
                  {figure.text}
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
      {changes && changes.size > 0 && (
        <dl className="bt-changes" aria-label="조절 전보다">
          {kpis(result.metrics).flatMap((item) => {
            const change = changes.get(item.key);
            return change
              ? [
                  <div key={item.key} data-change={item.key}>
                    <dt>{item.label}</dt>
                    <dd className="bt-num">
                      {item.text} <span data-verdict={change.verdict ?? undefined}>{change.text}</span>
                    </dd>
                  </div>,
                ]
              : [];
          })}
        </dl>
      )}
      <div className="bt-headline-foot">
        <button type="button" className="btn btn-ghost btn-sm" onClick={onAllMetrics}>
          전체 지표
        </button>
      </div>
    </div>
  );
}
