import { useEffect, useRef, useState } from "react";
import type { BacktestResult } from "../../../api/generated/BacktestResult";
import { periodIn, setPeriod, setStart, SPANS, startFor, startIn, TOOLBAR_PERIODS, type Located, type PeriodCode } from "../codeText";
import { kstToday } from "../minute/limits";
import type { RunPhase } from "../useBacktestRun";
import { Select } from "../../menu/Select";
import { PopoverFrame } from "../../overlay/PopoverFrame";
import { SlidingPlate } from "../../overlay/PagePlate";
import { PageFloat } from "../../pages/PageDrop";
import { Popover } from "../../../ui/Popover";
import { BADGE_LABEL, RUN_LIMIT_MS } from "../workbench";
import { koreanDate } from "./wording";
import { plainMessage } from "../../code-editor/plainMessage";

export interface RunView {
  phase: RunPhase;
  result: BacktestResult | null;
  cached: boolean;
  pending: boolean;
  cancelled: boolean;
  startedAt: number | null;
}

const QUIET = new Set(["done", "cached", "idle"]);

function RunPill({ run, auto, minute, onRun, onCancel }: { run: RunView; auto: boolean; minute: boolean; onRun: () => void; onCancel: () => void }) {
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
      <span className={QUIET.has(state) ? "sr-only" : "bt-run-pill bt-num"} role="status" data-state={state}>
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
      <Select<string>
        label="기간 고르기"
        className="page-select"
        value={custom ? "custom" : preset.label}
        options={[...SPANS.map(({ label }) => ({ value: label, label })), { value: "custom", label: "직접" }]}
        disabled={!current}
        onChange={(value) => {
          const chosen = SPANS.find(({ label }) => label === value);
          setPickingFor(chosen === undefined ? (located?.source ?? null) : null);
          if (chosen) onSet(startFor(chosen.years, today));
        }}
      />
      {custom && <input type="date" className="bt-span-date" aria-label="시작일 직접" value={start ?? ""} max={today} disabled={!current} onChange={(event) => onSet(event.target.value || null)} />}
    </div>
  );
}

function PeriodButtons({ located, current, onSet }: { located: Located | null; current: boolean; onSet: (code: PeriodCode) => void }) {
  const active = periodIn(located);
  return (
    <div className="bt-segment" role="group" aria-label="봉 주기">
      <SlidingPlate />
      {TOOLBAR_PERIODS.map(({ code, label }) => (
        <button key={code} type="button" aria-pressed={active === code} disabled={!current} onClick={() => onSet(code)}>
          {label}
        </button>
      ))}
    </div>
  );
}

const PERIOD_WORD: Record<string, string> = { "1D": "일봉", "1W": "주봉", "1M": "월봉", "1Q": "분기봉", "1Y": "연봉" };

const periodWord = (period: string) => PERIOD_WORD[period] ?? `${period.replace("m", "")}분봉`;

const rangeText = (result: BacktestResult) => `${result.firstDay ? koreanDate(result.firstDay) : "—"} ~ ${result.lastDay ? koreanDate(result.lastDay) : "—"}`;

function warningsOf(result: BacktestResult): string[] {
  const survivors = result.survivorsOnly && result.delisted === 0 ? ["상장폐지 종목이 빠져 있어 실제보다 좋게 나올 수 있습니다."] : [];
  const partial = result.badges.length > 0 ? ["일부 자료는 어림값이거나 최근 것만 있습니다. 계산 조건에서 확인하세요."] : [];
  return [...survivors, ...partial];
}

function Conditions({ phase, result, cached, auto, minute, onAuto }: { phase: string; result: BacktestResult | null; cached: boolean; auto: boolean; minute: boolean; onAuto: (auto: boolean) => void }) {
  return (
    <div className="bt-calc-body">
      {!minute && (
        <div className="bt-segment" role="group" aria-label="실행 방식" title="수동이면 Ctrl+Enter나 계산 단추로만 계산합니다">
          <SlidingPlate />
          <button type="button" aria-pressed={auto} onClick={() => onAuto(true)}>
            자동
          </button>
          <button type="button" aria-pressed={!auto} onClick={() => onAuto(false)}>
            수동
          </button>
        </div>
      )}
      {result ? (
        <>
          <p className="bt-num" data-testid="run-conditions" data-phase={phase}>
            {result.stocks.toLocaleString("ko-KR")}종목 · {periodWord(result.period)} · {rangeText(result)}
            {result.survivorsOnly && (
              <span className="bt-survivors">
                {result.delisted > 0 ? ` · 상장폐지 ${result.delisted.toLocaleString("ko-KR")}종목 포함(보존 뒤분만)` : " · 생존 종목만"}
              </span>
            )}
          </p>
          {result.survivorsOnly && <p className="bt-muted">상장폐지 종목은 보존을 시작한 뒤에 빠진 것만 포함합니다. 그 전 상장폐지분은 아직 없어 결과가 실제보다 좋게 나올 수 있습니다.</p>}
          {result.badges.length > 0 && (
            <ul className="bt-badges" aria-label="계열 배지">
              {result.badges.map((badge) => (
                <li key={badge.series} className="bt-series-badge" data-kind={badge.kind}>
                  <b>{BADGE_LABEL[badge.kind]}</b> {plainMessage(badge.message)}
                </li>
              ))}
            </ul>
          )}
          <p className="bt-muted bt-num">{cached ? "저장해 둔 결과를 보여 줍니다." : `계산에 ${result.elapsedMs.toLocaleString("ko-KR")}ms 걸렸습니다.`}</p>
        </>
      ) : (
        <p className="bt-muted">{minute ? "분봉을 받으면 계산합니다." : "코드를 고치면 바로 다시 계산합니다."}</p>
      )}
    </div>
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
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const warnings = run.result ? warningsOf(run.result) : [];
  return (
    <div className="bt-runbar" role="group" aria-label="실행 설정">
      {run.phase === "failed" && failure && (
        <p className="bt-banner bt-banner-danger bt-runbar-alert" role="alert">
          {failure}
        </p>
      )}
      <div className="bt-runbar-warnings">
        {warnings.map((warning) => (
          <p key={warning} className="bt-runbar-warning">
            {warning}
          </p>
        ))}
      </div>
      <PageFloat>
        <PeriodButtons located={located} current={current} onSet={(code) => located && onEdit(setPeriod(located, code))} />
        <SpanPicker located={located} current={current} today={kstToday(Date.now())} onSet={(start) => located && onEdit(setStart(located, start))} />
      </PageFloat>
      <RunPill run={run} auto={auto} minute={minute} onRun={onRun} onCancel={onCancel} />
      <button ref={anchor} type="button" className="btn btn-ghost btn-sm" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((now) => !now)}>
        계산 조건
      </button>
      {open && (
        <Popover anchor={anchor} role="dialog" aria-label="계산 조건" className="bt-calc-pop" onClose={() => setOpen(false)}>
          <PopoverFrame head={{ title: "계산 조건", onClose: () => setOpen(false) }}>
            <Conditions phase={run.phase} result={run.result} cached={run.cached} auto={auto} minute={minute} onAuto={onAuto} />
          </PopoverFrame>
        </Popover>
      )}
      <button type="button" className="btn btn-ghost btn-sm" aria-label="단축키" title="단축키 (?)" onClick={onKeys}>
        ?
      </button>
    </div>
  );
}
