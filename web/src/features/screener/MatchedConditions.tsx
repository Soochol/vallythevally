import type { Screen } from "../../api/generated/Screen";

export const MATCHED_LABEL = "맞은 조건";
const MARK_PX = 16;
const MARK_GAP_PX = 2;
const LABEL_MIN_PX = 56;
const MARKS_PER_LINE_MIN = 3;

export const matchedConditionTotal = (screen: Screen): number => (screen.orWithPrevious?.length ? screen.conditions.length : 0);

const marksPerLine = (total: number) => Math.max(MARKS_PER_LINE_MIN, Math.ceil(total / 2));
const marksWidth = (total: number) => marksPerLine(total) * (MARK_PX + MARK_GAP_PX) - MARK_GAP_PX;

export const matchedColumnPx = (total: number): number => (total === 0 ? 0 : Math.max(LABEL_MIN_PX, marksWidth(total)));

export function MatchedConditions({ total, matched }: { readonly total: number; readonly matched?: readonly number[] }) {
  if (!matched) return <span className="text-text-3">—</span>;
  const numbers = Array.from({ length: total }, (_, index) => index);
  return (
    <>
      <span className="sr-only">{MATCHED_LABEL} {matched.map((index) => index + 1).join(", ")}</span>
      <span aria-hidden="true" data-matched-conditions className="matched-marks" style={{ width: marksWidth(total) }}>
        {numbers.map((index) => (
          <span key={index} data-hit={matched.includes(index)} className="matched-mark">{index + 1}</span>
        ))}
      </span>
    </>
  );
}
