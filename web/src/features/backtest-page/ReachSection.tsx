import { fillWords, type FillAt } from "./report/fillTimes";
import type { BarUnit } from "./report/phrase";
import { signedPercentText } from "./report/wording";
import type { TimingState } from "./useTiming";

const HEADLINE_PCT = 3;

interface Props {
  buyAt: FillAt;
  bar: BarUnit;
  timing: TimingState;
  reportsFailure: boolean;
  takeProfit: { count: number; pct: number | null };
  disabled: boolean;
  onPick: (pct: number) => void;
}

const shareText = (share: number) => `${Math.round(share * 100)}%`;

export function ReachSection({ buyAt, bar, timing, reportsFailure, takeProfit, disabled, onPick }: Props) {
  if (timing.status === "error") {
    return reportsFailure ? (
      <section className="page-section" aria-label="산 값에서 오른 폭">
        <p className="bt-banner bt-banner-danger" role="alert">
          {timing.message}
        </p>
      </section>
    ) : null;
  }
  const reach = timing.data?.reach;
  const headline = reach?.rates.find((rate) => rate.pct === HEADLINE_PCT);
  if (!reach || !headline) return null;
  const split = takeProfit.count > 1;
  return (
    <section className="bt-reach page-section" aria-label="산 값에서 오른 폭" data-stale={timing.status === "loading" ? "" : undefined}>
      <div className="bt-part-head">
        <h2 className="page-section-title">
          {shareText(headline.share)}가 +{HEADLINE_PCT}%까지 올랐습니다
        </h2>
        <p className="bt-part-lead">
          {fillWords(bar).buy[buyAt]}에 산 값에서 파는 때까지 가장 높았던 값입니다. 가운데 값은 {signedPercentText(reach.median)}입니다. 익절은 빼고 셉니다.
        </p>
      </div>
      <ul className="bt-reach-rows">
        {reach.rates.map((rate) => {
          const here = !split && takeProfit.pct === rate.pct;
          return (
            <li key={rate.pct}>
              <button type="button" className="bt-reach-row" disabled={disabled || split} aria-pressed={here} onClick={() => !here && onPick(rate.pct)}>
                <span>+{rate.pct}% 이상</span>
                <span className="bt-reach-bar" aria-hidden="true">
                  <i style={{ width: `${rate.share * 100}%` }} />
                </span>
                <b className="bt-num">{shareText(rate.share)}</b>
                <span className="bt-reach-act">{split ? "" : here ? "지금 익절" : `익절 ${rate.pct}%로 바꾸기`}</span>
              </button>
            </li>
          );
        })}
      </ul>
      {split && <p className="bt-muted">익절을 여러 번에 나눠 팔고 있어 여기서는 바꿀 수 없습니다. 코드에서 고치세요.</p>}
    </section>
  );
}
