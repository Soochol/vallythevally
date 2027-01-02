import { useMemo } from "react";
import { PhoneTable, type PhoneTableColumn } from "../phone-ui/PhoneTable";
import { dayShortLabel, formatPct, formatWon } from "./journalEngine";
import { keyedFills, type KeyedFill } from "./journalFills";
import type { JournalTrade } from "./journalTypes";

interface FillRow extends KeyedFill {
  readonly fromAverage: number | null;
}

function fillRowsOf(trade: JournalTrade): readonly FillRow[] {
  let quantity = 0;
  let cost = 0;
  return keyedFills([trade]).map((keyed) => {
    const { fill } = keyed;
    const average = quantity > 0 ? cost / quantity : null;
    const fromAverage = average === null ? null : (fill.price / average - 1) * 100;
    if (fill.side === "sell") {
      const sold = Math.min(fill.qty, quantity);
      cost -= (average ?? 0) * sold;
      quantity -= sold;
    } else {
      cost += fill.price * fill.qty;
      quantity += fill.qty;
    }
    return { ...keyed, fromAverage };
  });
}

export function PhoneJournalFills({ trade }: { readonly trade: JournalTrade }) {
  const rows = useMemo(() => fillRowsOf(trade), [trade]);
  const dated = rows.some(({ fill }) => fill.day !== trade.exitDay);

  const columns: readonly [PhoneTableColumn<FillRow>, ...PhoneTableColumn<FillRow>[]] = [
    {
      key: "side",
      label: "구분",
      render: ({ fill, seq, multi }) => (
        <span className={fill.side === "sell" ? "phone-jrn-tone-dn" : "phone-jrn-tone-up"}>
          {`${fill.side === "sell" ? "매도" : "매수"}${multi ? ` ${seq}` : ""}`}
        </span>
      ),
    },
    {
      key: "time",
      label: "시각",
      width: dated ? 88 : 52,
      numeric: true,
      render: ({ fill }) => (
        <span className="phone-jrn-when">
          {fill.day !== trade.exitDay ? `${dayShortLabel(fill.day)} ${fill.timeLabel}` : fill.timeLabel}
        </span>
      ),
    },
    { key: "qty", label: "수량", width: 44, numeric: true, render: ({ fill }) => fill.qty.toLocaleString("ko-KR") },
    { key: "price", label: "단가", width: 72, numeric: true, render: ({ fill }) => formatWon(fill.price, false) },
    {
      key: "average",
      label: "평단 대비",
      width: 68,
      numeric: true,
      render: ({ fromAverage }) =>
        fromAverage === null ? (
          <span className="phone-jrn-when">—</span>
        ) : (
          <span className={fromAverage > 0 ? "phone-jrn-tone-up" : fromAverage < 0 ? "phone-jrn-tone-dn" : "phone-jrn-tone-flat"}>
            {formatPct(fromAverage)}
          </span>
        ),
    },
  ];

  return (
    <PhoneTable
      flow
      density="compact"
      className="phone-jrn-fills-table"
      ariaLabel="체결 내역"
      columns={columns}
      rows={rows}
      getRowKey={(row) => row.key}
    />
  );
}
