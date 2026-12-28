import { useId } from "react";
import type { BacktestBenchmark } from "../../api/generated/BacktestBenchmark";
import type { BacktestMetrics } from "../../api/generated/BacktestMetrics";
import { DialogFrame } from "../../ui/DialogParts";
import { CloseIcon } from "../../ui/icons";
import { benchmarkGroup, indexOnly } from "./benchmark";
import { direction, metricGroups } from "./compare";
import type { Check, WindowReturn } from "./workbench";

export function MetricSheet({ metrics, benchmark, idle }: { metrics: BacktestMetrics; benchmark: BacktestBenchmark | null; idle: boolean }) {
  const whole = benchmark ? [...metricGroups(metrics), benchmarkGroup(benchmark)] : metricGroups(metrics);
  const groups = !idle ? whole : benchmark ? [indexOnly(benchmarkGroup(benchmark))] : [];
  return (
    <section className="bt-section" aria-label="지표 전체">
      {idle && <p className="bt-muted">매매가 한 번도 없어 전략 지표는 없습니다.</p>}
      {groups.map((group) => (
        <section key={group.key} className="bt-sheet-group" aria-label={group.label} data-group={group.key}>
          <h3 className="bt-sheet-title">{group.label}</h3>
          <dl className="bt-sheet">
            {group.rows.map((row) => (
              <div key={row.key} data-metric={row.key}>
                <dt>{row.label}</dt>
                <dd className="bt-num">{row.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </section>
  );
}

export function MetricsDialog({ metrics, benchmark, idle, onClose }: { metrics: BacktestMetrics; benchmark: BacktestBenchmark | null; idle: boolean; onClose: () => void }) {
  const titleId = useId();
  return (
    <DialogFrame solid panelClassName="bt-dialog bt-metrics" labelledBy={titleId} onClose={onClose} width="w-[min(720px,calc(100vw-32px))] max-h-[88dvh]">
      <div className="bt-dialog-head">
        <h2 id={titleId}>전체 지표</h2>
        <button type="button" className="icon-btn" aria-label="닫기" onClick={onClose}>
          <CloseIcon />
        </button>
      </div>
      <div className="bt-dialog-body">
        <MetricSheet metrics={metrics} benchmark={benchmark} idle={idle} />
      </div>
    </DialogFrame>
  );
}

const TONE_LABEL: Record<Check["tone"], string> = { ok: "좋음", caution: "주의", info: "정보" };

export function CheckList({ checks }: { checks: Check[] }) {
  return (
    <section className="bt-section" aria-label="신뢰도 점검">
      <h2 className="bt-section-title page-section-title">자료 한계 · 신뢰도 점검</h2>
      <ul className="bt-checks">
        {checks.map((check) => (
          <li key={check.key} data-check={check.key} data-tone={check.tone}>
            <span className="bt-check-tone">{TONE_LABEL[check.tone]}</span>
            <b>{check.title}</b>
            <span>{check.text}</span>
            {check.lean && (
              <span className="bt-check-lean">
                결과가 기우는 쪽: <b>{check.lean}</b>
              </span>
            )}
            {check.remedy && <span className="bt-check-remedy">줄이려면: {check.remedy}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

const signedPct = (value: number) => `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(1)}%`;

export function WindowReturns({ windows, benchName }: { windows: WindowReturn[]; benchName: string | null }) {
  if (windows.length === 0) return null;
  const peak = Math.max(5, ...windows.flatMap((w) => [Math.abs(w.returnPct), w.benchPct === null ? 0 : Math.abs(w.benchPct)]));
  const scale = (value: number) => `${Math.min(100, (Math.abs(value) / peak) * 100).toFixed(1)}%`;
  return (
    <section className="bt-section bt-windows" aria-label="구간별 수익률">
      <div className="bt-windows-head">
        <h2 className="bt-section-title page-section-title">구간별 수익률</h2>
        <span className="bt-muted">전체 기간을 {windows.length}구간으로 나눈 수익률{benchName ? ` · ${benchName} 함께 표시` : ""}</span>
      </div>
      <ol className="bt-windows-grid">
        {windows.map((item) => (
          <li key={item.index} className="bt-window-card" data-window={item.index + 1}>
            <div className="bt-window-bars" aria-hidden="true">
              <div className="bt-window-half bt-window-pos">
                {item.returnPct >= 0 && <span className="bt-window-bar" data-dir="up" style={{ height: scale(item.returnPct) }} />}
                {item.benchPct !== null && item.benchPct >= 0 && <span className="bt-window-bar bt-window-bench" style={{ height: scale(item.benchPct) }} />}
              </div>
              <div className="bt-window-half bt-window-neg">
                {item.returnPct < 0 && <span className="bt-window-bar" data-dir="down" style={{ height: scale(item.returnPct) }} />}
                {item.benchPct !== null && item.benchPct < 0 && <span className="bt-window-bar bt-window-bench" style={{ height: scale(item.benchPct) }} />}
              </div>
            </div>
            <strong className="bt-num" data-dir={direction(item.returnPct)}>
              {signedPct(item.returnPct)}
            </strong>
            {item.benchPct !== null && <span className="bt-muted bt-num">{benchName ?? "지수"} {signedPct(item.benchPct)}</span>}
            <span className="bt-muted bt-num">구간 {item.index + 1} · {item.from.slice(0, 7)}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
