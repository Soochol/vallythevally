import type { BacktestResult } from "../../../api/generated/BacktestResult";
import { judgeVerdict, type NeighborCell, type ServerVerdictState } from "../verdict";
import { mapPercent, topDown } from "./neighborMap";
import { CheckList, WindowReturns } from "../Workbench";
import type { WindowReturn } from "../workbench";
import { trustAdvice, trustChecks, trustTitle, type TrustBar, type TrustCheck } from "./trustChecks";

const TONE_MARK: Record<TrustCheck["tone"], { path: string; label: string }> = {
  ok: { path: "M4 12.5l5 5 11-11", label: "통과" },
  warn: { path: "M12 5v9M12 18.5v.5", label: "주의" },
  bad: { path: "M6 6l12 12M18 6L6 18", label: "통과 못 함" },
  pending: { path: "M6 12h12", label: "확인 전" },
};

function Bars({ bars }: { bars: TrustBar[] }) {
  const peak = Math.max(...bars.map((bar) => Math.abs(bar.value)), Number.EPSILON);
  return (
    <dl className="bt-trust-bars">
      {bars.map((bar) => (
        <div key={bar.label}>
          <dt>{bar.label}</dt>
          <dd>
            <i aria-hidden="true" data-tone={bar.neutral ? "neutral" : bar.value < 0 ? "down" : "up"} style={{ width: `${((Math.abs(bar.value) / peak) * 62).toFixed(1)}%` }} />
            <span className="bt-num" data-dir={bar.neutral || bar.value === 0 ? undefined : bar.value < 0 ? "down" : "up"}>
              {bar.text}
            </span>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ReportNeighbors({ cells }: { cells: ReadonlyArray<NeighborCell> }) {
  return (
    <div className="bt-neighbor-grid" role="group" aria-label="둘레 검증 구간" data-rows={cells.length > 3 ? "3" : "1"}>
      {topDown(cells).map((cell) => (
        <span
          key={`${cell.dx},${cell.dy}`}
          className="bt-neighbor-cell bt-num"
          data-center={cell.isCenter ? "" : undefined}
          data-dir={cell.value === null || cell.value === 0 ? undefined : cell.value > 0 ? "up" : "down"}
          data-empty={cell.value === null ? "" : undefined}
          title={cell.isCenter ? "현재 값" : `(${cell.dx >= 0 ? `+${cell.dx}` : cell.dx}, ${cell.dy >= 0 ? `+${cell.dy}` : cell.dy})`}
        >
          {cell.value === null ? "·" : mapPercent(cell.value)}
        </span>
      ))}
    </div>
  );
}

interface Props {
  result: BacktestResult;
  report: ReturnType<typeof judgeVerdict>;
  server: ServerVerdictState | null;
  windows: WindowReturn[];
}

export function TrustSection({ result, report, server, windows }: Props) {
  const checks = trustChecks({ result, report, server });
  const cautions = report.limits.filter((limit) => limit.tone === "caution").length;
  return (
    <section className="bt-trust page-section" aria-label="믿어도 되나">
      <div className="bt-part-head">
        <h2 className="page-section-title">{trustTitle(checks)}</h2>
        {trustAdvice(checks) && <p className="bt-part-lead">{trustAdvice(checks)}</p>}
      </div>
      <ul className="bt-trust-grid" aria-label="판정 신호">
        {checks.map((check) => (
          <li key={check.key} data-signal={check.key} data-tone={check.tone}>
            <h3 className="bt-trust-title">
              <span className="bt-trust-mark">
                <svg viewBox="0 0 24 24" role="img" aria-label={TONE_MARK[check.tone].label}>
                  <path d={TONE_MARK[check.tone].path} />
                </svg>
              </span>
              {check.title}
            </h3>
            <p>{check.text}</p>
            {check.picture?.kind === "bars" && <Bars bars={check.picture.bars} />}
            {check.picture?.kind === "grid" && <ReportNeighbors cells={check.picture.cells} />}
          </li>
        ))}
      </ul>
      <details className="bt-limits">
        <summary>
          자료 한계와 구간별 수익률 보기{cautions > 0 ? ` · 주의 ${cautions}건` : ""}
        </summary>
        <CheckList checks={report.limits} />
        <WindowReturns windows={windows} benchName={result.benchmark?.name ?? null} />
      </details>
    </section>
  );
}
