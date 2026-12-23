import type { BacktestMetrics } from "../../../api/generated/BacktestMetrics";
import type { BacktestResult } from "../../../api/generated/BacktestResult";
import { versus } from "../benchmark";
import { kpiChanges, kpis } from "../compare";
import { hasNoTrades, headlineOf } from "./headline";

export function Hero({ result, base, stale, onAllMetrics }: { result: BacktestResult; base: BacktestMetrics | null; stale: boolean; onAllMetrics: () => void }) {
  const headline = headlineOf(result);
  const idle = hasNoTrades(result);
  const changes = base && !idle ? kpiChanges(base, result.metrics) : null;
  return (
    <div className="bt-headline" data-stale={stale ? "" : undefined}>
      {stale && <p className="bt-stale-tag">고치기 전 결과</p>}
      <h2 className="bt-headline-title">{headline.title}</h2>
      <p className="bt-headline-lead">{headline.lead}</p>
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
        {result.benchmark && (
          <dl className="bt-versus" aria-label="벤치마크 대비">
            {versus(result.benchmark).filter((item) => !idle || item.key === "indexTotal").map((item) => (
              <div key={item.key} data-versus={item.key}>
                <dt>{item.label}</dt>
                <dd className="bt-num" data-dir={item.dir}>
                  {item.text}
                </dd>
              </div>
            ))}
          </dl>
        )}
        <button type="button" className="btn btn-ghost btn-sm" onClick={onAllMetrics}>
          전체 지표
        </button>
      </div>
    </div>
  );
}
