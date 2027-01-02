import { direction } from "../../lib/format";
import "./RateTally.css";

export interface RateTallyCounts {
  readonly up: number;
  readonly down: number;
  readonly flat: number;
  readonly missing: number;
}

export function tallyRates(rates: readonly (number | null | undefined)[]): RateTallyCounts {
  const counts = { up: 0, down: 0, flat: 0, missing: 0 };
  for (const rate of rates) {
    if (rate === null || rate === undefined || !Number.isFinite(rate)) counts.missing += 1;
    else counts[direction(rate)] += 1;
  }
  return counts;
}

export function RateTally({ total, counts }: { readonly total?: number; readonly counts: RateTallyCounts | null }) {
  return (
    <p className="phone-tally num" data-testid="phone-rate-tally">
      {total !== undefined && `${total.toLocaleString("ko-KR")}종목`}
      {counts !== null && (
        <>
          {" "}
          <span>
            오름 <b className="text-up">{counts.up}</b>
          </span>{" "}
          <span>
            내림 <b className="text-down">{counts.down}</b>
          </span>{" "}
          <span>
            보합 <b>{counts.flat}</b>
          </span>
          {counts.missing > 0 && (
            <>
              {" "}
              <span>
                값 없음 <b>{counts.missing}</b>
              </span>
            </>
          )}
        </>
      )}
    </p>
  );
}
