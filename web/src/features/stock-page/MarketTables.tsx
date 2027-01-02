import type { ReactNode } from "react";
import type { ForeignHoldingDay } from "../../api/generated/ForeignHoldingDay";
import type { KstDate } from "../../api/generated/KstDate";
import { formatPercent, formatPrice } from "../../lib/format";
import { MissingValue, PercentValue, PhoneTable, type PhoneTableColumn, TableValue } from "../phone-ui";
import { toneOf } from "../market-page/marketFormat";
import { type InvestorBands, type PriceBands, roundedPrice } from "./marketModel";
import { periodEnds, periodKey, type PeriodUnit, UNIT_NAMES } from "./periodEnds";

const RATE_WIDTH = 88;
const INVESTOR_WIDTH = 80;

export interface ComparedLine {
  readonly side: "own" | "index" | "theme";
  readonly name: string;
  readonly rates: readonly number[];
}

export function CompareTable({ dates, lines, unit }: { readonly dates: readonly KstDate[]; readonly lines: readonly ComparedLine[]; readonly unit: PeriodUnit }) {
  return (
    <PhoneTable<number>
      flow
      density="compact"
      ariaLabel="수익률 비교"
      rows={periodEnds(dates, unit).toReversed()}
      getRowKey={(index) => dates[index]!}
      columns={[
        { key: "period", label: UNIT_NAMES[unit], render: (index) => periodKey(dates[index]!, unit) },
        ...lines.map(({ side, name, rates }): PhoneTableColumn<number> => ({
          key: side,
          label: side === "theme" ? "테마" : name,
          numeric: true,
          width: RATE_WIDTH,
          render: (index) => <PercentValue value={rates[index]} />,
        })),
      ]}
    />
  );
}

interface BandColumnsProps {
  readonly bands: PriceBands;
  readonly signed: (amount: number) => string;
}

export function BandTable({ bands, signed, now }: BandColumnsProps & { readonly now: number }) {
  const rows: readonly (number | "total")[] = [...bands.volumes.map((_, band) => band).toReversed(), "total"];
  const nowBand = Math.max(0, Math.min(bands.volumes.length - 1, Math.floor((now - bands.low) / bands.size)));
  return (
    <PhoneTable<number | "total">
      flow
      density="compact"
      ariaLabel="가격대별 순매수"
      rows={rows}
      getRowKey={String}
      activeRowKey={String(nowBand)}
      rowKind={(row) => (row === "total" ? "total" : undefined)}
      columns={[
        { key: "price", label: "가격대", render: (row) => (row === "total" ? "합계" : `${formatPrice(roundedPrice(bands.low + row * bands.size), false)}~`) },
        ...bands.investors.map(({ key, name, nets, total }): PhoneTableColumn<number | "total"> => ({
          key,
          label: name,
          numeric: true,
          width: INVESTOR_WIDTH,
          render: (row) => {
            const amount = row === "total" ? total : nets[row]!;
            return <TableValue text={signed(amount)} direction={toneOf(amount)} />;
          },
        })),
      ]}
    />
  );
}

interface AverageRow {
  readonly key: string;
  readonly name: string;
  readonly render: (investor: InvestorBands) => ReactNode;
}

export function InvestorAverageTable({ bands, now, weights }: { readonly bands: PriceBands; readonly now: number; readonly weights: readonly ForeignHoldingDay[] }) {
  const priceText = (price: number | null) => (price === null ? <MissingValue /> : formatPrice(roundedPrice(price), false));
  const weightRow = (key: string, name: string, day: ForeignHoldingDay): AverageRow => ({
    key,
    name,
    render: (investor) => (investor.key === "foreign" ? `${day.weightPct.toFixed(1)}%` : <MissingValue />),
  });
  const [first, last] = [weights[0], weights.at(-1)];
  const rows: readonly AverageRow[] = [
    { key: "bought", name: "순매수 평균", render: ({ boughtAt }) => priceText(boughtAt) },
    {
      key: "gap",
      name: "지금 차이",
      render: ({ boughtAt }) => {
        if (boughtAt === null) return <MissingValue />;
        const gap = (now / boughtAt - 1) * 100;
        return <TableValue text={formatPercent(gap)} direction={toneOf(gap)} />;
      },
    },
    { key: "sold", name: "순매도 평균", render: ({ soldAt }) => priceText(soldAt) },
    ...(first === undefined || last === undefined ? [] : [weightRow("first-weight", "보유율 처음", first), weightRow("last-weight", "보유율 지금", last)]),
  ];
  return (
    <PhoneTable<AverageRow>
      flow
      density="compact"
      ariaLabel="투자자별 평균 가격"
      rows={rows}
      getRowKey={(row) => row.key}
      columns={[
        { key: "name", label: "항목", render: (row) => row.name },
        ...bands.investors.map((investor): PhoneTableColumn<AverageRow> => ({
          key: investor.key,
          label: investor.name,
          numeric: true,
          width: INVESTOR_WIDTH,
          render: (row) => row.render(investor),
        })),
      ]}
    />
  );
}
