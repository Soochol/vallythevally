import type { ScreenerResult } from "../../api/generated/ScreenerResult";
import type { ScreenerStatus } from "../../api/generated/ScreenerStatus";
import { dayLabel } from "../../lib/screener";
import type { ResultTableDiff } from "./resultDiff";
import { writerNotice, WriterStatus } from "./ScreenerStatusBands";

const count = (n: number) => n.toLocaleString("ko-KR");

interface ResultSummaryProps {
  result: ScreenerResult | null;
  status: ScreenerStatus | undefined;
  diff: ResultTableDiff;
  filtered: { shown: number; total: number } | null;
}

export function ResultSummary({ result, status, diff, filtered }: ResultSummaryProps) {
  if (!result) return <span className="min-w-1 flex-1" />;
  const notice = status?.writer ? writerNotice(status, status.writer) : null;
  return (
    <>
      <span data-result-summary title={`기준일 ${dayLabel(result.asOf, result.asOf)}`} className="flex-none whitespace-nowrap text-[length:var(--ctrl-fs-s)] text-text-2">
        {filtered ? `${count(filtered.shown)} / ${count(filtered.total)}` : count(result.rows.length)}종목
      </span>
      <span className="flex min-w-0 flex-1 items-center gap-2 overflow-hidden whitespace-nowrap">
        {(diff.enteredCount > 0 || diff.exitedCount > 0) && (
          <span data-diff-counts className="inline-flex flex-none items-center gap-1 text-row-sub font-[600] tabular-nums">
            {diff.enteredCount > 0 && <span className="text-accent">+{count(diff.enteredCount)}</span>}
            {diff.exitedCount > 0 && <span className="text-text-3">−{count(diff.exitedCount)}</span>}
          </span>
        )}
        {status?.writer && notice && <WriterStatus state={status.writer.state} notice={notice} />}
      </span>
    </>
  );
}
