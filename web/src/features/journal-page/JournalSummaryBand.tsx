import { Badge } from "../ui/Badge";
import { formatPct, formatWon, toneClass, compactWonAmount } from "./journalEngine";
import type { JournalSummary } from "./journalTypes";

interface Props {
  readonly periodLabel: string;
  readonly allPeriod: boolean;
  readonly afterCost: boolean;
  readonly summary: JournalSummary;
}

function toned(value: number): string {
  const tone = toneClass(value);
  return tone === "" ? "" : `jrn-${tone}`;
}

export function JournalSummaryBand({ periodLabel, allPeriod, afterCost, summary }: Props) {
  const basis = `${periodLabel} 실현손익, 비용 ${summary.costEstimated ? "약 " : ""}${compactWonAmount(summary.cost)} ${afterCost ? "뺌" : "빼기 전"}`;
  return (
    <section className="jrn-band" aria-label="기간 손익 요약" data-testid="journal-summary-band">
      <div className="jrn-band-big" data-testid="journal-summary-net" title={basis} data-hover-tooltip="">
        <span className={toned(summary.net)}>{`${formatWon(summary.net)}원`}</span>
        <small className={toned(summary.retPct)}>{summary.buyAmt > 0 ? formatPct(summary.retPct) : "0.00%"}</small>
      </div>
      {allPeriod && (
        <Badge tone="neutral" size="xs" className="jrn-all-note-badge">
          최근 365일 + 저장분
        </Badge>
      )}
    </section>
  );
}
