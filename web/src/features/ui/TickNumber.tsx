import { useState } from "react";
import { shouldReplay } from "../../lib/motion";

export interface TickSplit {
  readonly head: string;
  readonly tail: string;
}

export function splitChanged(previous: string, next: string): TickSplit {
  if (previous === next) return { head: next, tail: "" };
  let index = 0;
  while (index < previous.length && index < next.length && previous[index] === next[index]) index += 1;
  return { head: next.slice(0, index), tail: next.slice(index) };
}

interface TickState {
  readonly value: number | null;
  readonly text: string;
  readonly splitAt: number;
  readonly direction: "up" | "down" | null;
  readonly turn: 0 | 1;
  readonly flashedAt: number | null;
}

const calm = (value: number | null, text: string): TickState => ({ value, text, splitAt: text.length, direction: null, turn: 0, flashedAt: null });

export function TickNumber({ value, text, scope = "" }: { value: number | null; text: string; scope?: string }) {
  const [state, setState] = useState<TickState>(() => calm(value, text));
  const [shownScope, setShownScope] = useState(scope);
  if (shownScope !== scope) {
    setShownScope(scope);
    setState(calm(value, text));
  } else if (state.value !== value || state.text !== text) {
    const settled = value === null || state.value === null || value === state.value;
    const now = performance.now();
    if (settled || !shouldReplay(state.flashedAt, now)) {
      setState({ ...state, value, text, splitAt: settled ? text.length : Math.min(state.splitAt, splitChanged(state.text, text).head.length) });
    } else {
      setState({ value, text, splitAt: splitChanged(state.text, text).head.length, direction: value > state.value! ? "up" : "down", turn: state.turn === 0 ? 1 : 0, flashedAt: now });
    }
  }
  const head = text.slice(0, state.splitAt);
  const tail = text.slice(state.splitAt);
  return (
    <>
      {head}
      {tail !== "" && <span className="tick-digits" data-flash={state.direction ?? undefined} data-flash-turn={state.direction ? state.turn : undefined}>{tail}</span>}
    </>
  );
}
