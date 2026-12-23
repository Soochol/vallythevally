import { useEffect, useMemo, useRef, useState } from "react";
import { runBacktest } from "../../api/backtest";
import type { BacktestDiagnostic } from "../../api/generated/BacktestDiagnostic";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import { failureText } from "./failureText";
import { locate, type Located } from "./codeText";

export const EDIT_DEBOUNCE_MS = 350;

export type RunPhase = "idle" | "running" | "done" | "invalid" | "failed";

export interface RunState {
  phase: RunPhase;
  result: BacktestResult | null;
  cached: boolean;
  diagnostics: BacktestDiagnostic[];
  located: Located | null;
  resultLocated: Located | null;
  resultSource: string | null;
  settledFor: string | null;
  failure: string | null;
}

const INITIAL: RunState = { phase: "idle", result: null, cached: false, diagnostics: [], located: null, resultLocated: null, resultSource: null, settledFor: null, failure: null };

function newSession(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }
}

export interface BacktestRun extends RunState {
  adopt: (located: Located) => void;
  runNow: () => void;
  cancel: () => void;
  pending: boolean;
  cancelled: boolean;
  startedAt: number | null;
}

export function useBacktestRun(source: string, enabled = true, auto = true): BacktestRun {
  const session = useMemo(newSession, []);
  const [state, setState] = useState<RunState>(INITIAL);
  const [nudge, setNudge] = useState(0);
  const sequence = useRef(0);
  const nudged = useRef(0);
  const current = useRef<AbortController | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [cancelledFor, setCancelledFor] = useState<string | null>(null);
  const autoRef = useRef(auto);
  useEffect(() => {
    autoRef.current = auto;
  });

  useEffect(() => {
    const ticket = ++sequence.current;
    if (!enabled) return;
    const now = nudge !== nudged.current;
    nudged.current = nudge;
    if (!autoRef.current && !now) return;
    const controller = new AbortController();
    current.current = controller;
    const timer = window.setTimeout(() => {
      if (!autoRef.current && !now) return;
      setState((s) => ({ ...s, phase: "running" }));
      setCancelledFor(null);
      setStartedAt(performance.now());
      runBacktest({ source, params: [], session }, controller.signal)
        .then((response) => {
          if (ticket !== sequence.current) return;
          if (response.kind === "invalid") {
            setState((s) => ({ ...s, phase: "invalid", diagnostics: response.diagnostics, settledFor: source, failure: null }));
            return;
          }
          const located = locate(source, response.source);
          setState({ phase: "done", result: response.result, cached: response.cached, diagnostics: [], located, resultLocated: located, resultSource: source, settledFor: source, failure: null });
        })
        .catch((error: unknown) => {
          if (ticket !== sequence.current || controller.signal.aborted) return;
          const message = failureText(error, "백테스트를 실행하지 못했습니다");
          setState((s) => ({ ...s, phase: "failed", settledFor: source, failure: message }));
        });
    }, now ? 0 : EDIT_DEBOUNCE_MS);
    return () => {
      setCancelledFor(null);
      window.clearTimeout(timer);
      controller.abort();
      setState((s) => (s.phase === "running" ? { ...s, phase: s.result ? "done" : "idle" } : s));
    };
  }, [source, session, enabled, nudge]);

  const adopt = (located: Located) => setState((s) => ({ ...s, located }));
  const runNow = () => setNudge((n) => n + 1);
  const cancel = () => {
    sequence.current += 1;
    current.current?.abort();
    setCancelledFor(source);
    setState((s) => (s.phase === "running" ? { ...s, phase: s.result ? "done" : "idle" } : s));
  };
  return { ...state, adopt, runNow, cancel, startedAt, cancelled: cancelledFor === source, pending: enabled && (state.phase === "running" || state.settledFor !== source) };
}
