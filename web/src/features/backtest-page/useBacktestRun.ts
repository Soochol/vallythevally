import { useEffect, useMemo, useRef, useState } from "react";
import { runBacktest } from "../../api/backtest";
import type { BacktestDiagnostic } from "../../api/generated/BacktestDiagnostic";
import type { BacktestResult } from "../../api/generated/BacktestResult";
import { ApiRequestError } from "../../api/http";
import { locate, type Located } from "./codeText";

export const EDIT_DEBOUNCE_MS = 350;

export type RunPhase = "idle" | "running" | "done" | "invalid" | "failed";

export interface RunState {
  phase: RunPhase;
  result: BacktestResult | null;
  cached: boolean;
  diagnostics: BacktestDiagnostic[];
  located: Located | null;
  resultSource: string | null;
  settledFor: string | null;
  failure: string | null;
}

const INITIAL: RunState = { phase: "idle", result: null, cached: false, diagnostics: [], located: null, resultSource: null, settledFor: null, failure: null };

function newSession(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function useBacktestRun(source: string, enabled = true): RunState & { adopt: (located: Located) => void; runNow: () => void; pending: boolean } {
  const session = useMemo(newSession, []);
  const [state, setState] = useState<RunState>(INITIAL);
  const [nudge, setNudge] = useState(0);
  const sequence = useRef(0);
  const nudged = useRef(0);

  useEffect(() => {
    const ticket = ++sequence.current;
    if (!enabled) return;
    const controller = new AbortController();
    const now = nudge !== nudged.current;
    nudged.current = nudge;
    const timer = window.setTimeout(() => {
      setState((s) => ({ ...s, phase: "running" }));
      runBacktest({ source, params: [], session }, controller.signal)
        .then((response) => {
          if (ticket !== sequence.current) return;
          if (response.kind === "invalid") {
            setState((s) => ({ ...s, phase: "invalid", diagnostics: response.diagnostics, settledFor: source, failure: null }));
            return;
          }
          setState({ phase: "done", result: response.result, cached: response.cached, diagnostics: [], located: locate(source, response.source), resultSource: source, settledFor: source, failure: null });
        })
        .catch((error: unknown) => {
          if (ticket !== sequence.current || controller.signal.aborted) return;
          const message = error instanceof ApiRequestError ? error.message : "백테스트를 실행하지 못했습니다";
          setState((s) => ({ ...s, phase: "failed", settledFor: source, failure: message }));
        });
    }, now ? 0 : EDIT_DEBOUNCE_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [source, session, enabled, nudge]);

  const adopt = (located: Located) => setState((s) => ({ ...s, located }));
  const runNow = () => setNudge((n) => n + 1);
  return { ...state, adopt, runNow, pending: enabled && (state.phase === "running" || state.settledFor !== source) };
}
