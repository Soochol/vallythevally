import { formatPercent, MINUS } from "../../lib/format";
import { toneOf } from "../market-page/marketFormat";
import { formatSignedWon } from "../symbol-card/symbolCardModel";
import { MissingValue, PhoneTable, TableValue } from "../phone-ui";
import { foreignNetOf, type Scene, type SceneSpan, type SceneWindow, scenePeriodShort } from "./sceneModel";
import type { QuarterValue } from "./stockPageModel";
import type { InvestorYear } from "./useStockPageData";

const SCENE_WIDTH = { period: 96, rate: 72, foreign: 76 } as const;
const QUARTER_WIDTH = { profit: 92, times: 84, marginRate: 76 } as const;
const SHOWN_QUARTER_ROWS = 5;

interface SceneRow {
  readonly index: number;
  readonly scene: Scene;
}

interface SceneTableProps {
  readonly shown: SceneWindow;
  readonly span: SceneSpan;
  readonly at: number;
  readonly investors: InvestorYear | undefined;
  readonly onPick: (scene: number) => void;
}

export function SceneTable({ shown, span, at, investors, onPick }: SceneTableProps) {
  return (
    <PhoneTable<SceneRow>
      flow
      density="compact"
      ariaLabel="장면 표"
      rows={shown.scenes.map((scene, index) => ({ scene, index }))}
      getRowKey={(row) => row.scene.text.from}
      activeRowKey={shown.scenes[at]?.text.from ?? null}
      onRowClick={(row) => onPick(row.index)}
      columns={[
        { key: "name", label: "장면", render: ({ scene }) => scene.text.name },
        {
          key: "period",
          label: "기간",
          numeric: true,
          width: SCENE_WIDTH.period,
          render: ({ scene }) => <span className="text-text-3">{scenePeriodShort(shown, scene, span)}</span>,
        },
        {
          key: "rate",
          label: "주가",
          numeric: true,
          width: SCENE_WIDTH.rate,
          render: ({ scene }) => <TableValue text={formatPercent(scene.rate)} direction={toneOf(scene.rate)} />,
        },
        {
          key: "foreign",
          label: "외국인",
          numeric: true,
          width: SCENE_WIDTH.foreign,
          render: ({ scene }) => {
            const net = foreignNetOf(shown, scene, investors);
            return net === null ? <MissingValue /> : <TableValue text={net.text} direction={toneOf(net.value)} />;
          },
        },
      ]}
    />
  );
}

interface QuarterRow extends QuarterValue {
  readonly before: number | null;
  readonly revenue: number | null;
}

function TimesCell({ value, before }: QuarterRow) {
  if (before === null) return <MissingValue />;
  if (before > 0 && value > 0) return <span className="text-text-2">{(value / before).toFixed(1)}배</span>;
  return <span className="text-text-2">{value > 0 ? "흑자 전환" : before > 0 ? "적자 전환" : "적자 지속"}</span>;
}

function MarginCell({ value, revenue }: QuarterRow) {
  if (revenue === null || revenue <= 0) return <MissingValue />;
  const margin = (value / revenue) * 100;
  return <span>{`${margin < 0 ? MINUS : ""}${Math.abs(margin).toFixed(1)}%`}</span>;
}

export function QuarterTable({ profits, revenues }: { readonly profits: readonly QuarterValue[]; readonly revenues: readonly QuarterValue[] }) {
  const valueOf = (values: readonly QuarterValue[], year: number, quarter: number) =>
    values.find((each) => each.year === year && each.quarter === quarter)?.value ?? null;
  const rows = profits.slice(-SHOWN_QUARTER_ROWS).toReversed().map((profit): QuarterRow => ({
    ...profit,
    before: valueOf(profits, profit.year - 1, profit.quarter),
    revenue: valueOf(revenues, profit.year, profit.quarter),
  }));
  if (rows.length === 0) return null;
  return (
    <div className="stock-quarters">
      <h3 className="page-part-title">분기 실적</h3>
      <PhoneTable<QuarterRow>
        flow
        density="compact"
        ariaLabel="분기 실적"
        rows={rows}
        getRowKey={(row) => `${row.year}-${row.quarter}`}
        columns={[
          { key: "quarter", label: "분기", render: (row) => `${String(row.year).slice(2)}년 ${row.quarter}분기` },
          { key: "profit", label: "영업이익", numeric: true, width: QUARTER_WIDTH.profit, render: (row) => formatSignedWon(row.value) },
          { key: "times", label: "1년 전의", numeric: true, width: QUARTER_WIDTH.times, render: (row) => <TimesCell {...row} /> },
          { key: "margin", label: "이익률", numeric: true, width: QUARTER_WIDTH.marginRate, render: (row) => <MarginCell {...row} /> },
        ]}
      />
    </div>
  );
}
