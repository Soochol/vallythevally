import { TableValue } from "../phone-ui";
import { direction, formatSignedNumber } from "../../lib/format";

export function FlowValue({ value, digits = 0 }: { readonly value: number | null; readonly digits?: 0 | 1 }) {
  if (value === null) return <TableValue text={null} />;
  const text = formatSignedNumber(value, digits);
  return <TableValue text={text} direction={direction(/^[+−]/.test(text) ? value : 0)} />;
}
