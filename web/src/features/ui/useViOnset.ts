import { useEffect, useRef, useState } from "react";
import type { SymbolCode } from "../../api/generated/SymbolCode";
import { PULSE_MS } from "../../lib/motion";
import { useSymbolVi } from "../../stores/symbolVi";

export const VI_ONSET_REPEAT = 2;
const VI_ONSET_MS = PULSE_MS * VI_ONSET_REPEAT;

export function useViOnset(code: SymbolCode): boolean {
  const krx = useSymbolVi(code, "krx")?.active === true;
  const nxt = useSymbolVi(code, "nxt")?.active === true;
  const active = krx || nxt;
  const wasActive = useRef(active);
  const [onset, setOnset] = useState(false);
  useEffect(() => {
    const before = wasActive.current;
    wasActive.current = active;
    if (!active || before) return;
    setOnset(true);
  }, [active]);
  useEffect(() => {
    if (!onset) return;
    const timer = setTimeout(() => setOnset(false), VI_ONSET_MS);
    return () => clearTimeout(timer);
  }, [onset]);
  return onset;
}
