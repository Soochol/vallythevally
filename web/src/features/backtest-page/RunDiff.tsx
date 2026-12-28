import { useMemo, useState } from "react";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import { formatNumber } from "./codeText";
import { formatPercent, metricRows, type Pinned } from "./compare";
import { diffLines } from "./offline";
import { paramDiff, type ExperimentRun, type RunParamValue } from "./runs";
import { TableHead } from "../ui/ColHead";

export interface RunCompareTarget extends Pinned {
  source: string;
  params: RunParamValue[];
  runId?: string;
  seq?: number;
}

interface RailProps {
  runs: ReadonlyArray<ExperimentRun>;
  currentFingerprint: string;
  canRecord: boolean;
  comparing: boolean;
  comparedRunId: string | null;
  compareBusy: boolean;
  onRecord: () => void;
  onToggleCompare: () => void;
  onSelectCompare: (run: ExperimentRun) => void;
  onOpen: (run: ExperimentRun) => void;
  onMemo: (id: string, memo: string) => void;
  onRemove: (id: string) => void;
}

function paramsSummary(params: ReadonlyArray<RunParamValue>): string {
  if (params.length === 0) return "";
  return params
    .slice(0, 3)
    .map((p) => `${p.name}=${formatNumber(p.value)}`)
    .join(" ");
}

export function RunHistoryRail({
  runs,
  currentFingerprint,
  canRecord,
  comparing,
  comparedRunId,
  compareBusy,
  onRecord,
  onToggleCompare,
  onSelectCompare,
  onOpen,
  onMemo,
  onRemove,
}: RailProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [memoDraft, setMemoDraft] = useState("");
  const matched = runs.find((r) => r.fingerprint === currentFingerprint) ?? null;

  const startMemo = (run: ExperimentRun) => {
    setEditingId(run.id);
    setMemoDraft(run.memo);
  };

  const commitMemo = (id: string) => {
    onMemo(id, memoDraft.trim());
    setEditingId(null);
  };

  return (
    <section className="bt-rail-section" aria-label="실험 기록">
      <div className="bt-rail-head">
        <h2 className="page-part-title">
          실험 기록 <span className="bt-num">({runs.length})</span>
        </h2>
        <button type="button" className="bt-rail-mini" aria-pressed={comparing} disabled={runs.length === 0 && !comparing} onClick={onToggleCompare}>
          A↔B 비교
        </button>
      </div>
      <div className="bt-run-record-row">
        <button type="button" className="bt-tool bt-run-record-btn" disabled={!canRecord} onClick={onRecord}>
          지금 상태 기록
        </button>
        <span className="bt-run-badge bt-num" data-recorded={matched ? "" : undefined}>
          {matched ? `기록됨 #${matched.seq}` : "기록 안 됨"}
        </span>
      </div>
      {runs.length === 0 ? (
        <p className="bt-muted bt-run-empty">아직 기록이 없습니다</p>
      ) : (
        <ul className="bt-run-list">
          {runs.map((run) => {
            const pText = paramsSummary(run.params);
            const active = comparedRunId === run.id;
            return (
              <li key={run.id} className="bt-run-card" data-run-id={run.id} data-seq={run.seq} data-active={active ? "" : undefined}>
                <div className="bt-run-top">
                  <span className="bt-dot" data-tone={run.verdict} aria-hidden="true" />
                  <b className="bt-run-title">
                    #{run.seq} {run.memo || run.name}
                  </b>
                </div>
                <div className="bt-run-meta bt-num">
                  {pText ? `${pText} · ` : ""}
                  한 해 {formatPercent(run.metrics.cagr)} · MDD {formatPercent(-run.metrics.maxDrawdown)}
                </div>
                {editingId === run.id && (
                  <form
                    className="bt-run-memo-form"
                    onSubmit={(event) => {
                      event.preventDefault();
                      commitMemo(run.id);
                    }}
                  >
                    <input
                      type="text"
                      className="bt-run-memo-input"
                      aria-label={`#${run.seq} 메모 입력`}
                      value={memoDraft}
                      placeholder="메모 입력"
                      onChange={(event) => setMemoDraft(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key !== "Escape") return;
                        event.preventDefault();
                        setEditingId(null);
                      }}
                    />
                    <button type="submit" className="bt-rail-mini">
                      저장
                    </button>
                  </form>
                )}
                <div className="bt-run-actions">
                  <button
                    type="button"
                    className="bt-rail-mini"
                    aria-pressed={active}
                    aria-label={`#${run.seq} A로 비교`}
                    disabled={compareBusy}
                    onClick={() => onSelectCompare(run)}
                  >
                    A
                  </button>
                  <button type="button" className="bt-rail-mini" aria-label={`#${run.seq} 열기`} onClick={() => onOpen(run)}>
                    열기
                  </button>
                  <button type="button" className="bt-rail-mini" aria-label={`#${run.seq} 메모`} onClick={() => startMemo(run)}>
                    메모
                  </button>
                  <button type="button" className="bt-rail-mini" aria-label={`#${run.seq} 지우기`} onClick={() => onRemove(run.id)}>
                    삭제
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

interface DiffProps {
  target: RunCompareTarget;
  result: BacktestResult;
  currentSource: string;
  currentParams: ReadonlyArray<RunParamValue>;
  onClose: () => void;
}

export function RunDiffPanel({ target, result, currentSource, currentParams, onClose }: DiffProps) {
  const rows = useMemo(() => metricRows(target.result.metrics, result.metrics), [target.result.metrics, result.metrics]);
  const changes = useMemo(() => paramDiff(target.params, currentParams), [target.params, currentParams]);
  const codeDiff = useMemo(() => diffLines(target.source, currentSource).filter((line) => line.kind !== "same"), [target.source, currentSource]);

  return (
    <section className="bt-compare" aria-label="Run Diff">
      <div className="bt-compare-head">
        <div className="bt-compare-title">
          <h2>Run Diff</h2>
          <span className="bt-compare-names bt-num">
            A {target.name} ↔ B 지금
          </span>
        </div>
        <button type="button" className="bt-tool" onClick={onClose}>
          비교 닫기
        </button>
      </div>
      <div className="bt-compare-params bt-num" aria-label="파라미터 차이">
        {changes.length === 0
          ? "파라미터 같음"
          : changes
              .map((c) => `${c.name} ${c.a === null ? "—" : formatNumber(c.a)}→${c.b === null ? "—" : formatNumber(c.b)}`)
              .join(" · ")}
      </div>
      <div className="bt-compare-scroll">
        <table className="bt-compare-table" aria-label="Run Diff 지표">
          <TableHead data-surface="page">
            <tr>
              <th scope="col">지표</th>
              <th scope="col" className="bt-num">
                A {target.name}
              </th>
              <th scope="col" className="bt-num">
                B 지금
              </th>
              <th scope="col" className="bt-num">
                B − A
              </th>
            </tr>
          </TableHead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} data-metric={row.key}>
                <th scope="row">{row.label}</th>
                <td className="bt-num">{row.a}</td>
                <td className="bt-num">{row.b}</td>
                <td className="bt-num" data-verdict={row.verdict ?? undefined}>
                  {row.diff}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="bt-compare-code">
        {codeDiff.length === 0 ? (
          <p className="bt-muted">코드 같음</p>
        ) : (
          <ul className="bt-diff" aria-label="코드 차이">
            {codeDiff.map((line, index) => (
              <li key={index} data-kind={line.kind}>
                {line.kind === "add" ? "+ " : "- "}
                {line.text}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
