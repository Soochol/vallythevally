import { useMemo, useState } from "react";
import type { MarketBriefMorning } from "../../api/generated/MarketBriefMorning";
import { toneOf } from "../market-page/marketFormat";
import { BriefSection, CompanyNotes, Notes, Schedule } from "./BriefParts";
import { dayTitle, gaugeText, plottedSteps, shortDay } from "./briefModel";
import { NightChart } from "./NightChart";
import { LinkedGroup, StoryStep } from "./NightStory";

export function MorningBoard({ board }: { readonly board: MarketBriefMorning }) {
  const [picked, setPicked] = useState<string | null>(null);
  const withChart = board.gauges.filter(({ chart }) => chart !== null);
  const charted = withChart.find(({ name }) => name === picked) ?? withChart[0];
  const plotted = useMemo(() => plottedSteps(board), [board]);
  return (
    <>
      <div>
        {!board.overnight && <p className="brief-note">미국장이 쉬어 {dayTitle(board.session)}에 끝난 장입니다.</p>}
        <div className="brief-gauges" role="group" aria-label="그래프로 볼 지표">
          {board.gauges.map((gauge) => {
            const text = gaugeText(gauge);
            return (
              <button key={gauge.name} type="button" aria-pressed={gauge === charted} disabled={gauge.chart === null} onClick={() => setPicked(gauge.name)}>
                <small>{gauge.name}</small><b>{text.value}</b><span className="brief-rate" data-tone={toneOf(gauge.change)}>{text.change}</span>
              </button>
            );
          })}
        </div>
      </div>
      <section className="brief-overnight" aria-label="간밤의 이야기">
        {charted !== undefined && <NightChart gauge={charted} gauges={board.gauges} steps={plotted} />}
        <ol className="brief-story">{board.story.map((step, index) => <StoryStep key={step.title} step={step} number={plotted.find((mark) => mark.index === index)?.number} />)}</ol>
      </section>
      <BriefSection title="이어진 국내 종목" note={`등락률은 ${shortDay(board.priced)} 정규장 종가`}>
        <ul className="brief-linked">{board.linked.map((group) => <LinkedGroup key={group.title} group={group} />)}</ul>
      </BriefSection>
      {board.company.length > 0 && <BriefSection title="마감 뒤 국내 기업 소식" note={`${shortDay(board.priced)} 16:00 뒤에 나온 소식 · 등락률은 그날 정규장 종가`}><CompanyNotes notes={board.company} /></BriefSection>}
      <Notes title="그 밖의 소식" notes={board.rest} />
      <Schedule events={board.schedule} />
    </>
  );
}
