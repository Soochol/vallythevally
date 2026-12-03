import { type PointerEvent, type RefObject, useLayoutEffect, useRef, useState } from "react";
import type { ReplayEngineFrame } from "../replay-core/replayEngine";
import { formatReplayClock, PREMARKET_START_MIN, REGULAR_END_MIN } from "../replay-core/replayModel";
import {
  exploreSessionPillFor,
  type ReplayBarState,
  sessionPillFor,
  type SessionPillSpec,
} from "./replayControls";

export interface TickReplayScrubberBinding {
  readonly clockMainRef: RefObject<HTMLSpanElement | null>;
  readonly clockMsRef: RefObject<HTMLSpanElement | null>;
  readonly sessionPillRef: RefObject<HTMLSpanElement | null>;
  readonly fillRef: RefObject<HTMLDivElement | null>;
  readonly thumbRef: RefObject<HTMLDivElement | null>;
  readonly scrubberRef: RefObject<HTMLDivElement | null>;
  readonly startSec: number;
  readonly endSec: number;
  readonly ended: boolean;
  readonly onScrubDown: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onScrubMove: (event: PointerEvent<HTMLDivElement>) => void;
  readonly onScrubUp: () => void;
}

const END_EPSILON_SEC = 0.15;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function setText(el: HTMLElement | null, text: string): void {
  if (el && el.textContent !== text) el.textContent = text;
}

function applySessionPill(el: HTMLSpanElement | null, pill: SessionPillSpec): void {
  if (!el) return;
  el.dataset.kind = pill.kind;
  el.dataset.tone = pill.tone;
  setText(el, pill.label);
}

export function useTickReplayScrubber(
  state: ReplayBarState | null,
  options: { readonly withMs: boolean },
): TickReplayScrubberBinding {
  const { withMs } = options;
  const clockMainRef = useRef<HTMLSpanElement>(null);
  const clockMsRef = useRef<HTMLSpanElement>(null);
  const sessionPillRef = useRef<HTMLSpanElement>(null);
  const fillRef = useRef<HTMLDivElement>(null);
  const thumbRef = useRef<HTMLDivElement>(null);
  const scrubberRef = useRef<HTMLDivElement>(null);
  const scrubbingRef = useRef(false);
  const endedRef = useRef(false);
  const [ended, setEnded] = useState(false);

  const active = state?.mode === "tick" ? state.active : null;
  const exploreTarget = state?.mode === "explore" ? state.target : null;

  const runId = active?.runId ?? null;
  const session = active?.session ?? null;
  const engine = active?.engine ?? null;
  const activeSecond = active?.control.activeSecond ?? PREMARKET_START_MIN * 60;
  const fallbackSecRef = useRef(activeSecond);
  fallbackSecRef.current = activeSecond;

  const startSec = session?.sessionStartSec ?? PREMARKET_START_MIN * 60;
  const endSec = session?.sessionEndSec ?? REGULAR_END_MIN * 60;
  const spanSec = Math.max(1, endSec - startSec);

  const exploreBarSec = exploreTarget?.barSec ?? null;
  const exploreSymbol = exploreTarget?.symbolName ?? null;
  const exploreCanStart = exploreTarget?.canStartTick ?? false;
  const exploreStatusNote = exploreTarget?.statusNote;

  useLayoutEffect(() => {
    const syncEnded = (next: boolean) => {
      if (endedRef.current !== next) {
        endedRef.current = next;
        setEnded(next);
      }
    };

    if (state === null) {
      scrubbingRef.current = false;
      syncEnded(false);
      return;
    }

    if (state.mode === "explore") {
      scrubbingRef.current = false;
      syncEnded(false);
      const clockMain = exploreBarSec !== null ? formatReplayClock(exploreBarSec, false) : "--:--:--";
      const clockMs = withMs && exploreBarSec !== null ? ".000" : "";
      setText(clockMainRef.current, clockMain);
      setText(clockMsRef.current, clockMs);
      applySessionPill(sessionPillRef.current, exploreSessionPillFor(state.target));
      const ratio = exploreBarSec !== null ? clamp((exploreBarSec - startSec) / spanSec, 0, 1) : 0;
      const pct = exploreBarSec !== null ? `${(ratio * 100).toFixed(3)}%` : "0%";
      if (fillRef.current) fillRef.current.style.width = pct;
      if (thumbRef.current) thumbRef.current.style.left = pct;
      if (scrubberRef.current) {
        scrubberRef.current.setAttribute("aria-valuenow", String(exploreBarSec !== null ? Math.round(exploreBarSec) : startSec));
        scrubberRef.current.setAttribute("aria-valuetext", `${clockMain}${clockMs}`);
      }
      return;
    }

    const paintTickValues = (cursorSec: number, inGap: boolean, singlePrice: boolean, isEnded: boolean) => {
      const clockText = formatReplayClock(cursorSec, withMs);
      const mainText = clockText.slice(0, 8);
      const msText = withMs ? clockText.slice(8) : "";
      setText(clockMainRef.current, mainText);
      setText(clockMsRef.current, msText);
      applySessionPill(sessionPillRef.current, sessionPillFor(inGap, singlePrice, cursorSec, isEnded));
      const ratio = clamp((cursorSec - startSec) / spanSec, 0, 1);
      const pct = `${(ratio * 100).toFixed(3)}%`;
      if (fillRef.current) fillRef.current.style.width = pct;
      if (thumbRef.current) thumbRef.current.style.left = pct;
      if (scrubberRef.current) {
        scrubberRef.current.setAttribute("aria-valuenow", String(Math.round(cursorSec)));
        scrubberRef.current.setAttribute("aria-valuetext", clockText);
      }
      syncEnded(isEnded);
    };

    if (!engine) {
      paintTickValues(fallbackSecRef.current, false, false, false);
      return;
    }

    return engine.subscribeFrame((frame: ReplayEngineFrame) => {
      const cursorSec = frame.cursorMs / 1_000;
      const isEnded = !frame.playing && !frame.buffering && cursorSec >= endSec - END_EPSILON_SEC;
      paintTickValues(cursorSec, frame.inGap, frame.singlePrice, isEnded);
    });
  }, [
    state === null ? "none" : state.mode,
    runId,
    engine,
    startSec,
    endSec,
    spanSec,
    withMs,
    exploreBarSec,
    exploreSymbol,
    exploreCanStart,
    exploreStatusNote,
  ]);

  const scrubFromClientX = (clientX: number, targetEl: HTMLDivElement) => {
    if (!engine) return;
    const rect = targetEl.getBoundingClientRect();
    const ratio = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    engine.seekSec(startSec + ratio * spanSec);
  };

  const onScrubDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!engine) return;
    event.preventDefault();
    scrubbingRef.current = true;
    event.currentTarget.setPointerCapture(event.pointerId);
    scrubFromClientX(event.clientX, event.currentTarget);
  };

  const onScrubMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!scrubbingRef.current) return;
    scrubFromClientX(event.clientX, event.currentTarget);
  };

  const onScrubUp = () => {
    scrubbingRef.current = false;
  };

  return {
    clockMainRef,
    clockMsRef,
    sessionPillRef,
    fillRef,
    thumbRef,
    scrubberRef,
    startSec,
    endSec,
    ended,
    onScrubDown,
    onScrubMove,
    onScrubUp,
  };
}
