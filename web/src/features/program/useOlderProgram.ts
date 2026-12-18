import { useCallback, useEffect, useRef, useState } from "react";
import type { ProgramTradePoint } from "../../api/generated/ProgramTradePoint";
import type { ProgramTradeTimeline } from "../../api/generated/ProgramTradeTimeline";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { getJson } from "../../api/http";
import { olderBottomOf, type ProgramOlderBottom } from "./program";

export const olderProgramPath = (code: SymbolCode, cursor: string): string =>
  `/api/symbols/${encodeURIComponent(code)}/program-trades?cursor=${encodeURIComponent(cursor)}`;

interface OlderProgram {
  readonly anchor: string;
  readonly points: readonly ProgramTradePoint[];
  readonly bottom: ProgramOlderBottom;
}

const NO_POINTS: readonly ProgramTradePoint[] = [];

export function useOlderProgram(code: SymbolCode, base: ProgramTradeTimeline | undefined, anchor: string) {
  const [held, setHeld] = useState<OlderProgram | null>(null);
  const inFlight = useRef<AbortController | null>(null);
  const current: OlderProgram = held !== null && held.anchor === anchor ? held : { anchor, points: NO_POINTS, bottom: olderBottomOf(base) };

  useEffect(() => () => {
    inFlight.current?.abort();
    inFlight.current = null;
  }, [code, anchor]);

  const load = useCallback(
    (cursor: string) => {
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      setHeld({ anchor, points: current.points, bottom: { kind: "loading", cursor } });
      getJson<ProgramTradeTimeline>(olderProgramPath(code, cursor), controller.signal).then(
        (page) => {
          if (controller.signal.aborted) return;
          inFlight.current = null;
          setHeld((previous) => (previous === null || previous.anchor !== anchor ? previous : { anchor, points: [...page.points, ...previous.points], bottom: olderBottomOf(page, cursor) }));
        },
        () => {
          if (controller.signal.aborted) return;
          inFlight.current = null;
          setHeld((previous) => (previous === null || previous.anchor !== anchor ? previous : { ...previous, bottom: { kind: "failed", cursor } }));
        },
      );
    },
    [code, anchor, current.points],
  );

  return { points: current.points, bottom: current.bottom, load };
}
