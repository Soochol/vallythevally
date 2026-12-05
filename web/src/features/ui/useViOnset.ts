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
  const seen = useRef({ code, active });
  const [pulse, setPulse] = useState({ code, seq: 0, on: false });
  useEffect(() => {
    const before = seen.current;
    seen.current = { code, active };
    if (before.code !== code || !active || before.active) return;
    setPulse((current) => ({ code, seq: current.seq + 1, on: true }));
  }, [code, active]);
  useEffect(() => {
    if (!pulse.on) return;
    const timer = setTimeout(() => setPulse((current) => (current.seq === pulse.seq ? { ...current, on: false } : current)), VI_ONSET_MS);
    return () => clearTimeout(timer);
  }, [pulse]);
  return pulse.on && pulse.code === code;
}
