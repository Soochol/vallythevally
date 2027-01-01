import { useState } from "react";
import type { MarketBriefMorning } from "../../api/generated/MarketBriefMorning";
import { toneOf } from "../market-page/marketFormat";
import { BriefSection, Notes, Schedule, Sources } from "./BriefParts";
import { dayTitle, gaugeText, shortDay } from "./briefModel";
import { NightChart } from "./NightChart";
import { LinkedGroup, StoryStep } from "./NightStory";

export function MorningBoard({ board }: { readonly board: MarketBriefMorning }) {
  const [picked, setPicked] = useState<string | null>(null);
  const withChart = board.gauges.filter(({ chart }) => chart !== null);
  const charted = withChart.find(({ name }) => name === picked) ?? withChart[0];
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
        {charted !== undefined && <NightChart gauge={charted} gauges={board.gauges} moments={board.moments} />}
        <ol className="brief-story">{board.story.map((step) => <StoryStep key={step.title} step={step} />)}</ol>
      </section>
      <BriefSection title="이어진 국내 종목" note={`${shortDay(board.priced)} 정규장 종가`}>
        <ul className="brief-linked">{board.linked.map((group) => <LinkedGroup key={group.title} group={group} />)}</ul>
      </BriefSection>
      {board.world.length > 0 && (
        <BriefSection title="해외 언론이 본 간밤">
          <ul className="brief-world">{board.world.map((view) => <li key={view.title}><Sources ids={view.sources} /><h3>{view.title}</h3><p>{view.text}</p></li>)}</ul>
        </BriefSection>
      )}
      <Notes title="그 밖의 소식" notes={board.rest} />
      <Schedule events={board.schedule} />
    </>
  );
}
