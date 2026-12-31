import type { MarketBriefClosingBell } from "../../api/generated/MarketBriefClosingBell";
import type { MarketBriefMarketDay } from "../../api/generated/MarketBriefMarketDay";
import { formatCount, formatLevel } from "../market-page/marketFormat";
import { TableHead } from "../ui/ColHead";
import { BriefSection, Rate, Sources, StockName } from "./BriefParts";
import { type EventMark, eventMarks, minuteOf, minuteShare, movedText, plotPaths, type PlotLine, wonText } from "./briefModel";

const AXIS = ["09:00", "11:10", "13:20", "15:30"] as const;

function MarketDay({ name, day }: { readonly name: string; readonly day: MarketBriefMarketDay }) {
  return (
    <div className="brief-market" role="group" aria-label={name}>
      <p className="brief-note">{name}</p>
      <p className="brief-level">{formatLevel(day.level)} <Rate value={day.percent} /></p>
      <div className="brief-breadth" aria-hidden="true"><i data-tone="up" style={{ flexGrow: day.rising }} /><i data-tone="down" style={{ flexGrow: day.falling }} /></div>
      <p className="brief-note">오른 종목 {formatCount(day.rising)} · 내린 종목 {formatCount(day.falling)} · 상한가 {formatCount(day.upperLimit)}</p>
    </div>
  );
}

interface PlotProps {
  readonly name: string;
  readonly lines: readonly (PlotLine & { readonly id: string })[];
  readonly marks: readonly EventMark[];
  readonly numbered: boolean;
}

function DayPlot({ name, lines, marks, numbered }: PlotProps) {
  const { zero, paths } = plotPaths(lines);
  return (
    <div className="brief-plot" data-numbered={numbered ? "" : undefined} role="img" aria-label={name}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        <path d={`M0 ${zero}H100`} data-line="zero" />
        {lines.map(({ id }, index) => <path key={id} d={paths[index]} data-line={id} />)}
      </svg>
      {marks.map(({ number, time, lowered }) => <i key={number} data-lowered={lowered ? "" : undefined} style={{ left: `${minuteShare(minuteOf(time))}%` }}>{numbered && <b>{number}</b>}</i>)}
    </div>
  );
}

export function ClosingBoard({ board }: { readonly board: MarketBriefClosingBell }) {
  const { kospi, kosdaq, investors, events } = board;
  const marks = eventMarks(events.map(({ time }) => time));
  const last = investors.at(-1);
  return (
    <>
      <div className="brief-two"><MarketDay name="코스피" day={kospi} /><MarketDay name="코스닥" day={kosdaq} /></div>
      <BriefSection title="하루의 흐름" said={board.flow}>
        <p className="brief-legend"><span data-line="kospi">코스피 <Rate value={kospi.percent} /></span><span data-line="kosdaq">코스닥 <Rate value={kosdaq.percent} /></span></p>
        <DayPlot name="코스피와 코스닥의 하루 등락률" lines={[{ id: "kospi", points: kospi.path }, { id: "kosdaq", points: kosdaq.path }]} marks={marks} numbered />
        {last !== undefined && (
          <>
            <p className="brief-legend"><span data-line="foreign">외국인 {wonText(last.foreignEok)}</span><span data-line="institution">기관 {wonText(last.institutionEok)}</span><span className="brief-note">코스피 순매수</span></p>
            <DayPlot
              name="코스피 외국인과 기관의 하루 순매수"
              lines={[{ id: "foreign", points: investors.map((point) => [point.minute, point.foreignEok]) }, { id: "institution", points: investors.map((point) => [point.minute, point.institutionEok]) }]}
              marks={marks}
              numbered={false}
            />
          </>
        )}
        <p className="brief-axis" aria-hidden="true">{AXIS.map((time) => <span key={time}>{time}</span>)}</p>
        <ol className="brief-events">
          {events.map((event, index) => <li key={`${event.time}${event.text}`}><b>{index + 1}</b><time>{event.time}</time><p>{event.text} <Sources ids={event.sources} /></p></li>)}
        </ol>
        <p className="brief-note">기사는 보도된 시각에 놓았습니다. 그 기사 때문에 지수가 움직였다는 뜻은 아닙니다.</p>
      </BriefSection>
      <BriefSection title="오른 까닭, 내린 까닭" note="테마에 든 종목을 줄 세웠을 때 가운데 값입니다.">
        <ul className="brief-rows">
          {board.reasons.map((reason) => <li key={reason.theme}><b>{reason.theme} <Rate value={reason.percent} /></b><p>{reason.text} <Sources ids={reason.sources} /></p><span className="brief-note">{movedText(reason)}</span></li>)}
        </ul>
      </BriefSection>
      <BriefSection title="올랐다가 식은 종목" said={board.cooled}>
        <table className="brief-table">
          <TableHead><tr><th scope="col">종목</th><th scope="col" data-align="end">장중 최고</th><th scope="col" data-align="end">종가</th></tr></TableHead>
          <tbody>{board.cooledStocks.map((stock) => <tr key={stock.code}><th scope="row"><StockName {...stock} /></th><td><Rate value={stock.high} /></td><td><Rate value={stock.close} /></td></tr>)}</tbody>
        </table>
      </BriefSection>
    </>
  );
}
