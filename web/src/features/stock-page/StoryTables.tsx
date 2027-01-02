import { formatPercent } from "../../lib/format";
import { toneOf } from "../market-page/marketFormat";
import { MissingValue, PhoneTable, TableValue } from "../phone-ui";
import { foreignNetOf, type Scene, type SceneSpan, type SceneWindow, scenePeriodShort } from "./sceneModel";
import type { InvestorYear } from "./useStockPageData";

const SCENE_WIDTH = { period: 96, rate: 72, foreign: 76 } as const;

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
