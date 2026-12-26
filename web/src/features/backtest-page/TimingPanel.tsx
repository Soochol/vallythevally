import { TableHead } from "../ui/ColHead";
import type { BacktestTimingCell } from "../../api/generated/BacktestTimingCell";
import { direction, formatSignedPercent } from "./compare";
import { AT_LABEL, fillWords, type FillAt, type FillTimes } from "./report/fillTimes";
import type { BarUnit } from "./report/phrase";
import type { TimingState } from "./useTiming";

const BUYS: FillAt[] = ["open", "close"];

const HOLDS: ReadonlyArray<{ bars: number; at: FillAt }> = [
  { bars: 0, at: "close" },
  { bars: 1, at: "open" },
  { bars: 1, at: "close" },
];

interface Props {
  times: FillTimes;
  bar: BarUnit;
  timing: TimingState;
  disabled: boolean;
  onPick: (cell: BacktestTimingCell) => void;
}

export function TimingPanel({ times, bar, timing, disabled, onPick }: Props) {
  const words = fillWords(bar);
  const headOf = (hold: (typeof HOLDS)[number]) => `${hold.bars === 0 ? words.boughtBar : `${hold.bars}${bar} 뒤`} ${AT_LABEL[hold.at]}`;
  return (
    <section className="bt-timing" aria-label="사고파는 때 비교" data-stale={timing.status === "loading" && timing.data ? "" : undefined}>
      <h2 className="bt-section-title page-part-title">사고파는 때가 달랐다면 어땠을까요</h2>
      <p className="bt-muted">매매 한 건의 평균 손익입니다. 누르면 그 때로 바뀝니다.</p>
      {timing.status === "error" ? (
        <p className="bt-banner bt-banner-danger" role="alert">
          {timing.message}
        </p>
      ) : !timing.data || timing.data.cells.length === 0 ? (
        <p className="bt-muted" role="status">
          사는 때와 파는 때를 바꿔 다시 계산하고 있습니다.
        </p>
      ) : (
        <table className="bt-timing-grid">
          <TableHead data-surface="page">
            <tr>
              <td />
              {HOLDS.map((hold) => (
                <th key={headOf(hold)} scope="col">
                  {headOf(hold)}
                </th>
              ))}
            </tr>
          </TableHead>
          <tbody>
            {BUYS.map((buyAt) => (
              <tr key={buyAt}>
                <th scope="row">{words.buy[buyAt]}</th>
                {HOLDS.map((hold) => {
                  const cell = timing.data!.cells.find((item) => item.buyAt === buyAt && item.bars === hold.bars && item.sellAt === hold.at);
                  const here = times.buyAt === buyAt && times.hold?.bars === hold.bars && times.hold.at === hold.at;
                  return (
                    <td key={headOf(hold)}>
                      {cell ? (
                        <button
                          type="button"
                          className="bt-timing-cell bt-num"
                          data-dir={direction(cell.averageReturn)}
                          aria-pressed={here}
                          aria-label={`${words.buy[buyAt]}에 사서 ${headOf(hold)}에 팔기: ${formatSignedPercent(cell.averageReturn)}`}
                          disabled={disabled}
                          onClick={() => !here && onPick(cell)}
                        >
                          {formatSignedPercent(cell.averageReturn)}
                        </button>
                      ) : (
                        <span className="bt-muted">·</span>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
