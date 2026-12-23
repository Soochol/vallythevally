import { toneClass } from "./journalEngine";

export function SignedBar({ value, widest }: { readonly value: number; readonly widest: number }) {
  const tone = toneClass(value);
  return (
    <span className="jrn-sbar" aria-hidden="true">
      {tone && <i className={`jrn-sbar-${tone} jrn-bg-${tone}`} style={{ width: `${((Math.abs(value) / Math.max(1, widest)) * 50).toFixed(1)}%` }} />}
    </span>
  );
}
