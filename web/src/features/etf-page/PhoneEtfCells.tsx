import type { EtfChangeRow } from "../../api/generated/EtfChangeRow";
import { direction, formatSignedNumber, MINUS } from "../../lib/format";
import { MissingValue, type PhoneTableSort, TableValue } from "../phone-ui";
import { Badge } from "../ui/Badge";
import { formatRealChange } from "./etfModel";
import type { SortState } from "./tableSort";

const WON_PER_EOK = 100_000_000;

export function SignedEok({ won }: { readonly won: number | null }) {
  if (won === null) return <MissingValue />;
  const text = formatSignedNumber(won / WON_PER_EOK, 0);
  return <TableValue text={text} direction={direction(/^[+−]/.test(text) ? won : 0)} />;
}

export function Eok({ won }: { readonly won: number | null }) {
  if (won === null) return <MissingValue />;
  return <TableValue text={Math.round(won / WON_PER_EOK).toLocaleString("ko-KR")} />;
}

export function RealChange({ value }: { readonly value: number | null }) {
  if (value === null) return <MissingValue />;
  return <TableValue text={formatRealChange(value).replace("-", MINUS)} direction={direction(Math.round(value * 1000))} />;
}

export function QuantityChange({ row, change }: { readonly row: EtfChangeRow["kind"] | undefined; readonly change: number | null }) {
  if (row === undefined) return <MissingValue />;
  if (row === "added") return <Badge tone="accent">편입</Badge>;
  if (row === "removed") return <Badge tone="warning">편출</Badge>;
  if (row === "unchanged" || change === null) return <span className="etf-muted">그대로</span>;
  return <RealChange value={change} />;
}

export function EtfName({ name, action }: { readonly name: string; readonly action?: string }) {
  return (
    <>
      <span className="phone-etf-name">{name}</span>
      {action !== undefined && <span className="sr-only"> {action}</span>}
    </>
  );
}

export function tableSortOf<K extends string>(order: SortState | null): PhoneTableSort<K> | null {
  return order === null ? null : { key: order.key as K, direction: order.descending ? "desc" : "asc" };
}

export function sortStateOf(sort: PhoneTableSort<string>): SortState {
  return { key: sort.key, descending: sort.direction === "desc" };
}
