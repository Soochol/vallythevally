import type { JournalFill, JournalTrade } from "./journalTypes";

export interface KeyedFill {
  readonly key: string;
  readonly fill: JournalFill;
  readonly seq: number;
  readonly multi: boolean;
  readonly rtIdx: number;
}

export function keyedFills(trades: readonly JournalTrade[]): readonly KeyedFill[] {
  const out: Omit<KeyedFill, "key">[] = [];
  trades.forEach((t, ti) => {
    t.buys.forEach((fill, i) => out.push({ fill, seq: i + 1, multi: t.buys.length > 1, rtIdx: ti + 1 }));
    t.sells.forEach((fill, i) => out.push({ fill, seq: i + 1, multi: t.sells.length > 1, rtIdx: ti + 1 }));
  });
  out.sort(
    (a, b) =>
      a.fill.day.localeCompare(b.fill.day) ||
      a.fill.minutes - b.fill.minutes ||
      a.fill.orderNo.localeCompare(b.fill.orderNo, undefined, { numeric: true }),
  );
  const uses = new Map<string, number>();
  return out.map((row) => {
    const { side, day, orderNo, minutes, price } = row.fill;
    const identity = [side, day, orderNo, minutes, price].join("|");
    const nth = (uses.get(identity) ?? 0) + 1;
    uses.set(identity, nth);
    return { ...row, key: `${identity}|${nth}` };
  });
}

export const fillOfKey = (fills: readonly KeyedFill[], key: string | null): JournalFill | null =>
  fills.find((row) => row.key === key)?.fill ?? null;
