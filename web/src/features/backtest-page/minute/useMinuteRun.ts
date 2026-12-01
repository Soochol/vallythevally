import { useEffect, useMemo, useRef, useState } from "react";
import type { BacktestDiagnostic } from "../../../api/generated/BacktestDiagnostic";
import type { BacktestResult } from "../../../api/generated/BacktestResult";
import type { MinutePeriod } from "../../../lib/symbol";
import { EDIT_DEBOUNCE_MS } from "../useBacktestRun";
import { apiPages, apiVi, fetchMinute, type PageSource, type StockProgress, type ViSource } from "./fetch";
import type { MinutePlan } from "./limits";
import type { MinuteBars } from "./protocol";
import { browserMinuteRunner, type MinuteRunner } from "./runner";

export interface Loaded {
  readonly key: string;
  readonly bars: readonly MinuteBars[];
}

export interface MinuteState {
  readonly loading: boolean;
  readonly progress: readonly StockProgress[];
  readonly loaded: Loaded | null;
  readonly phase: "idle" | "running" | "done" | "invalid" | "failed";
  readonly result: BacktestResult | null;
  readonly resultSource: string | null;
  readonly diagnostics: BacktestDiagnostic[];
  readonly failure: string | null;
}

export const planKey = (plan: Pick<MinutePlan, "period" | "codes" | "range">) => `${plan.period}|${plan.codes.join(",")}|${plan.range.from}|${plan.range.to}`;

const IDLE: MinuteState = { loading: false, progress: [], loaded: null, phase: "idle", result: null, resultSource: null, diagnostics: [], failure: null };

export function useMinuteRun(source: string, plan: MinutePlan | null, pages: PageSource = apiPages, makeRunner: () => MinuteRunner = browserMinuteRunner, vi: ViSource = apiVi) {
  const [state, setState] = useState<MinuteState>(IDLE);
  const runner = useMemo(makeRunner, [makeRunner]);
  const fetching = useRef<AbortController | null>(null);
  useEffect(() => () => runner.dispose(), [runner]);
  useEffect(() => () => fetching.current?.abort(), []);

  const fresh = plan !== null && state.loaded !== null && state.loaded.key === planKey(plan);
  const bars = fresh ? state.loaded?.bars ?? null : null;

  useEffect(() => {
    if (!bars || bars.length === 0) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      setState((s) => ({ ...s, phase: "running" }));
      void runner.run(source, [], bars).then((outcome) => {
        if (!alive || outcome.kind === "superseded") return;
        if (outcome.kind === "done") setState((s) => ({ ...s, phase: "done", result: outcome.result, resultSource: source, diagnostics: [], failure: null }));
        else if (outcome.kind === "invalid") setState((s) => ({ ...s, phase: "invalid", diagnostics: outcome.diagnostics, failure: null }));
        else setState((s) => ({ ...s, phase: "failed", failure: outcome.message }));
      });
    }, EDIT_DEBOUNCE_MS);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [source, bars, runner]);

  const load = () => {
    if (!plan || plan.problems.length > 0) return;
    fetching.current?.abort();
    const controller = new AbortController();
    fetching.current = controller;
    const key = planKey(plan);
    const waiting: StockProgress[] = plan.codes.map((code) => ({ code, pages: 0, bars: 0, oldest: null, state: "waiting" }));
    setState((s) => ({ ...s, loading: true, progress: waiting, failure: null }));
    const report = (p: StockProgress) => setState((s) => ({ ...s, progress: s.progress.map((q) => (q.code === p.code ? p : q)) }));
    fetchMinute(plan.codes, plan.period as MinutePeriod, plan.range, pages, controller.signal, report, vi).then(
      (loaded) => {
        if (controller.signal.aborted) return;
        const usable = loaded.filter((b) => b.t.length > 0);
        setState((s) => ({ ...s, loading: false, loaded: { key, bars: usable }, failure: usable.length === 0 ? "받은 분봉이 없습니다. 종목코드와 기간을 확인하세요." : null, phase: usable.length === 0 ? "failed" : s.phase }));
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setState((s) => ({ ...s, loading: false, phase: "failed", failure: error instanceof Error ? error.message : "분봉을 받지 못했습니다" }));
      },
    );
  };
  const cancel = () => {
    fetching.current?.abort();
    setState((s) => ({ ...s, loading: false }));
  };
  return { ...state, fresh, load, cancel };
}
