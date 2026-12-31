import { signedEok, toneOf } from "./marketFormat";

export const amountText = (value: number | null): string => (value === null ? "—" : Math.round(value) === 0 ? "0" : signedEok(Math.round(value)));

export function InvestorAmount({ value, plain = false }: { value: number | null; plain?: boolean }) {
  return <b className="mk-num" data-tone={value === null || plain ? undefined : toneOf(Math.round(value))}>{amountText(value)}</b>;
}
