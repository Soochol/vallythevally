import type { Market } from "../../api/generated/Market";
import { INSTITUTION_DETAIL_LINES, LINE_LABEL, OTHER_LINES, type ToggleLine } from "./cumulativeLines";
import { LineSwatch } from "./FlowPlot";
import type { DetailCoverage, FlowFigures } from "./flowFigures";
import { isToday } from "./flowFigures";
import { PERIOD_LABEL, type FlowPeriod } from "./flowPeriod";
import { MARKET_LABEL } from "./derivedFormat";
import { signedEok, toneOf } from "./marketFormat";

const MISSING = "—";

function RailRow({ line, on, figures, enabled, onToggle }: { line: ToggleLine; on: boolean; figures: FlowFigures | null; enabled: boolean; onToggle: (line: ToggleLine) => void }) {
  const value = figures?.[line] ?? null;
  return (
    <li>
      <button
        type="button"
        className="mk-rail-row"
        data-line={line}
        data-has-value={value !== null ? "true" : undefined}
        aria-pressed={on}
        disabled={!enabled}
        onClick={() => onToggle(line)}
      >
        <span className="mk-rail-mark">{on && <LineSwatch line={line} />}</span>
        <span className="mk-rail-name">{LINE_LABEL[line]}</span>
        <b className="mk-num" data-tone={value === null ? undefined : toneOf(value)}>{value === null ? MISSING : signedEok(Math.round(value))}</b>
      </button>
    </li>
  );
}

export function InstitutionRail({
  market,
  period,
  figures,
  detailCoverage = null,
  lines,
  onToggle,
}: {
  market: Market;
  period: FlowPeriod;
  figures: FlowFigures | null;
  detailCoverage?: DetailCoverage | null;
  lines: ReadonlySet<ToggleLine>;
  onToggle: (line: ToggleLine) => void;
}) {
  const interactive = isToday(period);
  const rows = (keys: readonly ToggleLine[]) => (
    <ul className="mk-rail-list">
      {keys.map((line) => (
        <RailRow key={line} line={line} on={interactive && lines.has(line)} figures={figures} enabled={interactive} onToggle={onToggle} />
      ))}
    </ul>
  );
  return (
    <aside className="mk-rail" aria-label="기관 세부 순매수" data-testid="institution-rail">
      <div className="mk-rail-title">
        <h3>기관 세부 순매수</h3>
        <span className="mk-rail-meta">
          {MARKET_LABEL[market]} · {period === "today" ? "오늘 누적" : `${PERIOD_LABEL[period]} 누적`}
          {detailCoverage !== null && (
            <> · <span className="mk-num" data-testid="institution-detail-coverage">{`${detailCoverage.days}/${detailCoverage.total}일`}</span></>
          )}
        </span>
      </div>
      {rows(INSTITUTION_DETAIL_LINES)}
      <div className="mk-rail-title">
        <h3>그 밖의 주체</h3>
      </div>
      {rows(OTHER_LINES)}
      <span className="mk-rail-hint">{interactive ? "줄을 누르면 차트에 선이 켜집니다" : "차트 선 켜기는 오늘 화면에서만 됩니다"}</span>
    </aside>
  );
}
