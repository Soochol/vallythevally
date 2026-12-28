import { useMemo, useState } from "react";
import type { EtfHolding } from "../../../api/generated/EtfHolding";
import { Segmented, type SegmentedOption } from "../../ui/Segmented";
import { FundTreemap, type TreemapLens } from "./FundTreemap";
import { signedText, toneOf } from "./etfText";
import { fundDayHeadline, fundDayOf, fundMovesHeadline, type Pull, pullRowsOf } from "./fundStory";
import { PageBlock } from "./PageBlock";
import type { HoldingMove, MoveSide } from "./stockMoves";
import { TableDialog } from "./TableDialog";
import { useDayRates } from "./useDayRates";

const NEARLY_ALL = 0.98;

const lensOptions = (days: number): readonly SegmentedOption<TreemapLens>[] => [
  { value: "day", label: "하루 등락" },
  { value: "moves", label: `${days}일 사이 바뀐 비중` },
];

function weightBefore(moves: ReadonlyMap<string, HoldingMove> | null, code: string): string {
  if (moves === null) return "자료 없음";
  const move = moves.get(code);
  if (move === undefined) return "바꾸지 않음";
  return move.kind === "added" ? "새로 담음" : `${(move.beforeBps / 100).toFixed(2)}%`;
}

function PullRow({ pull, largest, oneSided }: { pull: Pull; largest: number; oneSided: boolean }) {
  const width = largest === 0 ? 0 : (Math.abs(pull.points) / largest) * (oneSided ? 100 : 50);
  return (
    <div className="eb-pull" data-one-sided={oneSided} data-side={pull.points > 0 ? "up" : "down"}>
      <span className="eb-row-name">{pull.name}</span>
      <span className="eb-pull-track" aria-hidden="true"><i style={{ width: `${width}%` }} /></span>
      <span className="eb-row-value" data-tone={toneOf(pull.points)}>{signedText(pull.points)}%p</span>
    </div>
  );
}

export function FundHoldings({
  fundName,
  holdings,
  moves,
  comparedDays,
  onOpenStock,
}: {
  fundName: string;
  holdings: readonly EtfHolding[];
  moves: Readonly<Record<MoveSide, readonly HoldingMove[]>> | null;
  comparedDays: number;
  onOpenStock: (code: string) => void;
}) {
  const [lens, setLens] = useState<TreemapLens>("day");
  const [tableOpen, setTableOpen] = useState(false);
  const rates = useDayRates(useMemo(() => holdings.map((holding) => holding.code), [holdings]));
  const day = useMemo(() => fundDayOf(holdings, rates.rates), [holdings, rates.rates]);
  const pulls = pullRowsOf(day);
  const moveByCode = useMemo(() => new Map([...(moves?.bought ?? []), ...(moves?.sold ?? [])].map((move) => [move.code, move])), [moves]);
  const anyPull = pulls.raised.length + pulls.lowered.length > 0;
  const oneSided = pulls.raised.length === 0 || pulls.lowered.length === 0;
  const pullTitle = pulls.raised.length === 0 ? "끌어내린 종목" : pulls.lowered.length === 0 ? "끌어올린 종목" : "끌어올리고 내린 종목";
  const coverageNote = rates.failed
    ? " 등락을 받지 못해 모두 회색입니다."
    : day.pulls.length > 0 && day.coverage < NEARLY_ALL
      ? ` 등락은 비중의 ${Math.round(day.coverage * 100)}%만 받아 나머지는 회색입니다.`
      : "";

  return (
    <PageBlock
      name="구성 종목"
      headline={lens === "moves" && moves !== null ? fundMovesHeadline(moves, comparedDays) : fundDayHeadline(holdings, day, rates.dayName)}
      floats
      actions={
        <>
          <Segmented label="트리맵 색" mode="pressed" options={lensOptions(comparedDays)} value={lens} onChange={(next) => setLens(next)} />
          <button type="button" className="btn" onClick={() => setTableOpen(true)}>표로 보기</button>
        </>
      }
    >
      <div className="eb-duo" data-single={!anyPull}>
        <div>
          <FundTreemap holdings={holdings} day={rates} moves={moveByCode} comparedDays={comparedDays} lens={lens} onOpenStock={onOpenStock} />
          <p className="eb-hint">넓이는 비중입니다.{coverageNote}</p>
        </div>
        {anyPull && (
          <div>
            <h3 className="page-part-title">{rates.dayName} {pullTitle}</h3>
            {pulls.raised.map((pull) => <PullRow key={pull.code} pull={pull} largest={pulls.largest} oneSided={oneSided} />)}
            {pulls.lowered.map((pull) => <PullRow key={pull.code} pull={pull} largest={pulls.largest} oneSided={oneSided} />)}
            <p className="eb-hint">비중에 등락을 곱한 값입니다. 실제 ETF 가격과 조금 다를 수 있습니다.</p>
          </div>
        )}
      </div>
      {tableOpen && (
        <TableDialog
          title={`${fundName} 구성`}
          columns={["종목", "비중", `${rates.dayName} 등락`, `${comparedDays}일 전 비중`]}
          rows={holdings.toSorted((a, b) => b.weightBps - a.weightBps).map((holding) => {
            const rate = rates.rates.get(holding.code);
            return {
              key: holding.code,
              name: holding.name,
              cells: [
                { text: `${(holding.weightBps / 100).toFixed(2)}%` },
                rate === undefined ? { text: "없음", tone: "flat" } : { text: `${signedText(rate)}%`, tone: toneOf(rate) },
                { text: weightBefore(moves === null ? null : moveByCode, holding.code) },
              ],
            };
          })}
          onClose={() => setTableOpen(false)}
        />
      )}
    </PageBlock>
  );
}
