import { useMemo, useState } from "react";
import { type EtfMoveHorizon, useEtfMoveScores } from "../../../api/etf";
import type { EtfMoveOutcome } from "../../../api/generated/EtfMoveOutcome";
import { EmptyState, ErrorState, Skeleton } from "../../overlay/State";
import { Segmented, type SegmentedOption } from "../../ui/Segmented";
import { dayText, signedText } from "./etfText";
import { type ComparedScore, comparedScores, scoreAxis } from "./moveScores";
import { PageBlock } from "./PageBlock";
import { TipRow, TipTitle } from "../../overlay/TipContent";
import { usePointerTip } from "../../overlay/usePointerTip";
import { subject } from "../../../lib/josa";

const FIRST_ROWS = 10;
const ENOUGH_DAYS = 20;
const SCORE_SKELETON_HEIGHT = 420;

type HorizonKey = "1" | "5" | "20";
const HORIZON_OPTIONS: readonly SegmentedOption<HorizonKey>[] = [
  { value: "1", label: "1일 뒤" },
  { value: "5", label: "5일 뒤" },
  { value: "20", label: "20일 뒤" },
];
const HORIZON_DAYS: Readonly<Record<HorizonKey, EtfMoveHorizon>> = { "1": 1, "5": 5, "20": 20 };

const laterText = (days: number): string => (days === 1 ? "다음 날" : `${days}거래일 뒤`);

function headlineOf(best: ComparedScore | undefined, days: number): string | null {
  if (best === undefined) return null;
  return `${subject(best.fundName)} 담은 종목은 ${laterText(days)} 평균 ${signedText(best.bought.averagePct, 1)}%, 덜어낸 종목은 ${signedText(best.sold.averagePct, 1)}%였습니다`;
}

function OutcomeTip({ word, outcome, days }: { word: string; outcome: EtfMoveOutcome; days: number }) {
  return (
    <>
      <TipTitle>{word} 종목 {outcome.count}번, {laterText(days)} 평균 {signedText(outcome.averagePct)}%</TipTitle>
      {outcome.examples.map((example, index) => <TipRow key={`${example.code}/${index}`} name={example.name}>{signedText(example.changePct)}%</TipRow>)}
    </>
  );
}

export function MoveScoreSection({ onOpenFund }: { onOpenFund: (code: string) => void }) {
  const [horizon, setHorizon] = useState<HorizonKey>("1");
  const [everyRowShown, setEveryRowShown] = useState(false);
  const scores = useEtfMoveScores(HORIZON_DAYS[horizon]);
  const { tip, showTip, hideTip } = usePointerTip();
  const rows = useMemo(() => comparedScores(scores.data?.rows ?? []), [scores.data]);
  const axis = useMemo(() => scoreAxis(rows), [rows]);
  const shown = everyRowShown ? rows : rows.slice(0, FIRST_ROWS);
  const { data } = scores;
  const days = HORIZON_DAYS[horizon];

  const lead = (() => {
    if (data === undefined || data.firstDay === null || data.lastDay === null || rows.length === 0) return undefined;
    const span = data.firstDay === data.lastDay ? dayText(data.lastDay) : `${dayText(data.firstDay)}부터 ${dayText(data.lastDay)}까지`;
    const early = data.measuredDays < ENOUGH_DAYS ? ` 아직 ${data.measuredDays}거래일치라 우연일 수 있습니다.` : "";
    return `${span} 담거나 덜어낸 종목의 등락을 평균 냈습니다.${early}`;
  })();

  return (
    <PageBlock name="담은 뒤 성적" headline={headlineOf(rows[0], days)} lead={lead} actions={<Segmented label="성적을 재는 때" mode="pressed" options={HORIZON_OPTIONS} value={horizon} onChange={(next) => setHorizon(next)} />}>
      {scores.isError && data === undefined ? (
        <ErrorState message="담은 뒤 성적을 받지 못했습니다" retry={() => void scores.refetch()} />
      ) : data === undefined ? (
        <Skeleton label="담은 뒤 성적을 불러오는 중" shape="row" rows={FIRST_ROWS} minHeight={SCORE_SKELETON_HEIGHT} />
      ) : rows.length === 0 ? (
        <EmptyState kind="waiting" title={`담거나 덜어낸 뒤 ${days}거래일이 지난 자료를 기다리는 중입니다`} />
      ) : (
        <div className="eb-scores">
          <div className="eb-score" data-head="true" aria-hidden="true">
            <span>ETF</span>
            <span className="eb-score-track">{axis.ticks.map((tick) => <small key={tick} style={{ left: `${axis.placeOf(tick)}%` }}>{signedText(tick, 0)}%</small>)}</span>
            <span>차이</span>
          </div>
          {shown.map((row) => {
            const [sold, bought] = [axis.placeOf(row.sold.averagePct), axis.placeOf(row.bought.averagePct)];
            return (
              <button
                key={row.fundCode}
                type="button"
                className="eb-score"
                aria-label={`${row.fundName}, 담은 종목 평균 ${signedText(row.bought.averagePct)}%, 덜어낸 종목 평균 ${signedText(row.sold.averagePct)}%`}
                onClick={() => {
                  hideTip();
                  onOpenFund(row.fundCode);
                }}
              >
                <span className="eb-row-name">{row.fundName}</span>
                <span className="eb-score-track" onPointerLeave={hideTip}>
                  <s style={{ left: `${axis.placeOf(0)}%` }} />
                  <i style={{ left: `${Math.min(sold, bought)}%`, width: `${Math.abs(bought - sold)}%` }} />
                  <u data-side="sold" style={{ left: `${sold}%` }} onPointerMove={(event) => showTip(event, `${horizon}/${row.fundCode}/sold`, () => <OutcomeTip word="덜어낸" outcome={row.sold} days={days} />)} />
                  <u data-side="bought" style={{ left: `${bought}%` }} onPointerMove={(event) => showTip(event, `${horizon}/${row.fundCode}/bought`, () => <OutcomeTip word="담은" outcome={row.bought} days={days} />)} />
                </span>
                <b className="eb-row-value">{signedText(row.gapPoints, 1)}%p</b>
              </button>
            );
          })}
        </div>
      )}
      {shown.length < rows.length && <button type="button" className="btn eb-more" onClick={() => setEveryRowShown(true)}>ETF {rows.length}개 모두 보기</button>}
      {tip}
    </PageBlock>
  );
}
