import { Badge } from "../ui/Badge";
import { formatCompactWon, formatPct, formatWon, toneClass, compactWonAmount } from "./journalEngine";
import type { JournalSummary } from "./journalTypes";
import type { PnlBucket } from "./review";

interface Props {
  readonly periodLabel: string;
  readonly allPeriod: boolean;
  readonly afterCost: boolean;
  readonly summary: JournalSummary;
  readonly counting: boolean;
  readonly heldCount: number;
  readonly buckets: readonly PnlBucket[];
  readonly activeBucket: string | null;
  readonly onPick: (bucket: PnlBucket) => void;
}

const BAR_REACH = 30;
const BAR_MIDDLE = 44;

function toned(value: number): string {
  const tone = toneClass(value);
  return tone === "" ? "" : `jrn-${tone}`;
}

function DayBars({ buckets, activeBucket, onPick }: Pick<Props, "buckets" | "activeBucket" | "onPick">) {
  const reach = buckets.reduce((max, bucket) => Math.max(max, Math.abs(bucket.pnl)), 1);
  const best = buckets.reduce<PnlBucket | null>((found, bucket) => (bucket.pnl > (found?.pnl ?? 0) ? bucket : found), null);
  const worst = buckets.reduce<PnlBucket | null>((found, bucket) => (bucket.pnl < (found?.pnl ?? 0) ? bucket : found), null);
  const every = Math.max(1, Math.ceil(buckets.length / 12));
  return (
    <div className="jrn-bars" role="group" aria-label="기간 손익 막대" data-testid="journal-summary-spark">
      {buckets.map((bucket, index) => {
        const height = bucket.pnl === 0 ? 1 : Math.max(2, (Math.abs(bucket.pnl) / reach) * BAR_REACH);
        const top = bucket.pnl > 0 ? BAR_MIDDLE - height : BAR_MIDDLE;
        const named = bucket === best || bucket === worst;
        return (
          <button
            key={bucket.key}
            type="button"
            className="jrn-bar"
            aria-pressed={activeBucket === bucket.key}
            aria-label={`${bucket.label} ${formatWon(bucket.pnl)}원, ${bucket.count}건`}
            disabled={bucket.count === 0}
            onClick={() => onPick(bucket)}
          >
            <svg viewBox="0 0 10 88" preserveAspectRatio="none" aria-hidden="true">
              <rect className={bucket.pnl > 0 ? "jrn-f-up" : bucket.pnl < 0 ? "jrn-f-dn" : "jrn-f-flat"} x="2" width="6" y={top} height={height} />
            </svg>
            {named && (
              <span className={`jrn-bar-value ${toned(bucket.pnl)}`} data-edge={bucket.pnl > 0 ? "top" : "bottom"}>
                {formatCompactWon(bucket.pnl)}
              </span>
            )}
            <span className="jrn-bar-label">{index % every === 0 ? bucket.label.replace(/^\d+\.0?/, "") : ""}</span>
          </button>
        );
      })}
    </div>
  );
}

export function JournalSummaryBand({ periodLabel, allPeriod, afterCost, summary, counting, heldCount, buckets, activeBucket, onPick }: Props) {
  return (
    <section className="jrn-band" aria-label="기간 손익 요약" data-testid="journal-summary-band">
      <div className="jrn-band-cell">
        <div className="jrn-band-k">
          <span>{`${periodLabel} 실현손익, 비용 ${summary.costEstimated ? "약 " : ""}${compactWonAmount(summary.cost)} ${afterCost ? "뺌" : "빼기 전"}`}</span>
          {allPeriod && (
            <Badge tone="neutral" size="xs" className="jrn-all-note-badge">
              최근 365일 + 저장분
            </Badge>
          )}
        </div>
        <div className="jrn-band-big" data-testid="journal-summary-net">
          <span className={toned(summary.net)}>{`${formatWon(summary.net)}원`}</span>
          <small className={toned(summary.retPct)}>{summary.buyAmt > 0 ? formatPct(summary.retPct) : "0.00%"}</small>
        </div>
        <dl className="jrn-band-facts">
          <div data-testid="journal-summary-trades">
            <dt>거래</dt>
            <dd>{counting ? "—" : `${summary.count}건`}</dd>
            {!counting && <dd className="jrn-mute">{`스윙 ${summary.swingCount}`}</dd>}
          </div>
          {heldCount > 0 && (
            <div data-testid="journal-summary-held">
              <dt>보유 중</dt>
              <dd>{`${heldCount}건`}</dd>
            </div>
          )}
          <div>
            <dt>승률</dt>
            <dd>{!counting && summary.count > 0 ? `${summary.winRate.toFixed(0)}%` : "—"}</dd>
            {!counting && <dd className="jrn-mute">{`${summary.wins}승 ${summary.losses}패`}</dd>}
          </div>
          <div>
            <dt>평균 수익, 손실</dt>
            <dd>{counting ? "—" : `${summary.wins > 0 ? formatCompactWon(summary.avgWin) : "—"} / ${summary.losses > 0 ? formatCompactWon(-Math.abs(summary.avgLoss)) : "—"}`}</dd>
          </div>
          <div>
            <dt>최대 낙폭</dt>
            <dd>{counting || summary.mdd === 0 ? "—" : formatCompactWon(-Math.abs(summary.mdd))}</dd>
          </div>
          <div data-testid="journal-summary-volume">
            <dt>매수 · 매도</dt>
            <dd>{`${formatCompactWon(summary.buyAmt, false)} · ${formatCompactWon(summary.sellAmt, false)}`}</dd>
          </div>
        </dl>
      </div>
      <DayBars buckets={buckets} activeBucket={activeBucket} onPick={onPick} />
    </section>
  );
}
