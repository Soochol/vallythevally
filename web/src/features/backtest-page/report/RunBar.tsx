import { useEffect, useState } from "react";
import type { BacktestResult } from "../../../api/generated/BacktestResult";
import { periodIn, setPeriod, setStart, SPANS, startFor, startIn, TOOLBAR_PERIODS, type Located, type PeriodCode } from "../codeText";
import { kstToday } from "../minute/limits";
import type { RunPhase } from "../useBacktestRun";
import { BADGE_LABEL, RUN_LIMIT_MS } from "../workbench";

export interface RunView {
  phase: RunPhase;
  result: BacktestResult | null;
  cached: boolean;
  pending: boolean;
  cancelled: boolean;
  startedAt: number | null;
}

function RunPill({ run, auto, minute, onAuto, onRun, onCancel }: { run: RunView; auto: boolean; minute: boolean; onAuto: (auto: boolean) => void; onRun: () => void; onCancel: () => void }) {
  const [now, setNow] = useState(() => performance.now());
  useEffect(() => {
    if (run.phase !== "running") return;
    const timer = window.setInterval(() => setNow(performance.now()), 200);
    return () => window.clearInterval(timer);
  }, [run.phase]);
  const elapsed = run.phase === "running" && run.startedAt !== null ? Math.max(0, now - run.startedAt) : 0;
  const state = run.phase === "running" ? "running" : run.cancelled ? "cancelled" : run.pending ? (auto ? "waiting" : "manual") : run.phase === "invalid" ? "invalid" : run.phase === "failed" ? "failed" : run.result ? (run.cached ? "cached" : "done") : "idle";
  const text = {
    running: "계산 중",
    invalid: "코드 오류",
    failed: "실패",
    waiting: "곧 계산",
    manual: "고친 코드 계산 전",
    cancelled: "취소함 · Ctrl+Enter로 다시",
    cached: "캐시",
    done: `완료 · ${run.result?.elapsedMs.toLocaleString("ko-KR") ?? 0}ms`,
    idle: "대기",
  }[state];
  return (
    <div className="bt-run" role="group" aria-label="실행">
      {!minute && (
        <div className="bt-segment" role="group" aria-label="실행 방식" title="수동이면 Ctrl+Enter나 계산 단추로만 계산합니다">
          <button type="button" aria-pressed={auto} onClick={() => onAuto(true)}>
            자동
          </button>
          <button type="button" aria-pressed={!auto} onClick={() => onAuto(false)}>
            수동
          </button>
        </div>
      )}
      <span className="bt-run-pill bt-num" role="status" data-state={state}>
        {text}
        {elapsed > 1000 && <span className="bt-run-bar" aria-hidden="true" style={{ width: `${Math.min(100, (elapsed / RUN_LIMIT_MS) * 100).toFixed(1)}%` }} />}
      </span>
      {state === "running" && elapsed > 1000 && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={onCancel}>
          취소
        </button>
      )}
      {!minute && (!auto || state === "cancelled") && state !== "running" && (
        <button type="button" className="btn btn-sm" onClick={onRun} title="Ctrl+Enter">
          계산
        </button>
      )}
    </div>
  );
}

function SpanPicker({ located, current, today, onSet }: { located: Located | null; current: boolean; today: string; onSet: (start: string | null) => void }) {
  const start = startIn(located);
  const preset = SPANS.find(({ years }) => startFor(years, today) === start);
  const [pickingFor, setPickingFor] = useState<string | null>(null);
  const custom = (located !== null && pickingFor === located.source) || preset === undefined;
  return (
    <div className="bt-span" role="group" aria-label="기간">
      <select
        aria-label="기간 고르기"
        value={custom ? "custom" : preset.label}
        disabled={!current}
        onChange={(event) => {
          const chosen = SPANS.find(({ label }) => label === event.target.value);
          setPickingFor(chosen === undefined ? (located?.source ?? null) : null);
          if (chosen) onSet(startFor(chosen.years, today));
        }}
      >
        {SPANS.map(({ label }) => (
          <option key={label} value={label}>
            {label}
          </option>
        ))}
        <option value="custom">직접</option>
      </select>
      {custom && <input type="date" className="bt-span-date" aria-label="시작일 직접" value={start ?? ""} max={today} disabled={!current} onChange={(event) => onSet(event.target.value || null)} />}
    </div>
  );
}

function PeriodButtons({ located, current, onSet }: { located: Located | null; current: boolean; onSet: (code: PeriodCode) => void }) {
  const active = periodIn(located);
  return (
    <div className="bt-segment" role="group" aria-label="봉 주기">
      {TOOLBAR_PERIODS.map(({ code, label }) => (
        <button key={code} type="button" aria-pressed={active === code} disabled={!current} onClick={() => onSet(code)}>
          {label}
        </button>
      ))}
    </div>
  );
}

function Status({ phase, result, failure, minute }: { phase: string; result: BacktestResult | null; failure: string | null; minute: boolean }) {
  if (phase === "failed" && failure) return <p className="bt-banner bt-banner-danger" role="alert">{failure}</p>;
  if (!result) return <p className="bt-muted" role="status">{minute ? "분봉을 받으면 계산합니다." : "코드를 고치면 바로 다시 계산합니다."}</p>;
  return (
    <>
      <p className="bt-muted bt-num" role="status" data-phase={phase}>
        {result.stocks.toLocaleString("ko-KR")}종목 · {result.period} · {result.firstDay ?? "—"} ~ {result.lastDay ?? "—"}
        {result.survivorsOnly && (
          <span className="bt-survivors" title="상장폐지 종목은 보존을 시작한 뒤에 빠진 것만 포함합니다. 그 전 상장폐지분은 아직 없어 결과가 실제보다 좋게 나올 수 있습니다.">
            {result.delisted > 0 ? ` · 상장폐지 ${result.delisted.toLocaleString("ko-KR")}종목 포함(보존 뒤분만)` : " · 생존 종목만"}
          </span>
        )}
      </p>
      {result.badges.length > 0 && (
        <ul className="bt-badges" aria-label="계열 배지">
          {result.badges.map((badge) => (
            <li key={badge.series} className="bt-series-badge" data-kind={badge.kind} title={badge.message}>
              <b>{BADGE_LABEL[badge.kind]}</b> {badge.series}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

interface Props {
  run: RunView;
  failure: string | null;
  auto: boolean;
  minute: boolean;
  located: Located | null;
  current: boolean;
  onEdit: (next: Located) => void;
  onAuto: (auto: boolean) => void;
  onRun: () => void;
  onCancel: () => void;
  onKeys: () => void;
}

export function RunBar({ run, failure, auto, minute, located, current, onEdit, onAuto, onRun, onCancel, onKeys }: Props) {
  return (
    <div className="bt-runbar" role="group" aria-label="실행 설정">
      <PeriodButtons located={located} current={current} onSet={(code) => located && onEdit(setPeriod(located, code))} />
      <SpanPicker located={located} current={current} today={kstToday(Date.now())} onSet={(start) => located && onEdit(setStart(located, start))} />
      <RunPill run={run} auto={auto} minute={minute} onAuto={onAuto} onRun={onRun} onCancel={onCancel} />
      <div className="bt-runbar-status">
        <Status phase={run.phase} result={run.result} failure={failure} minute={minute} />
      </div>
      <button type="button" className="btn btn-ghost btn-sm" aria-label="단축키" title="단축키 (?)" onClick={onKeys}>
        ?
      </button>
    </div>
  );
}
