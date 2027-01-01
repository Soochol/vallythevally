import type { MarketBriefMorning } from "../../api/generated/MarketBriefMorning";
import type { MarketBriefUsSector } from "../../api/generated/MarketBriefUsSector";
import { toneOf } from "../market-page/marketFormat";
import { BriefFlow } from "./BriefFlow";
import { BriefSection, Moves, Notes, Rate, Schedule, Shade, Sources, StockRates } from "./BriefParts";
import { dayTitle, gaugeText, shortDay } from "./briefModel";

function UsSector({ sector, rated }: { readonly sector: MarketBriefUsSector; readonly rated: boolean }) {
  return (
    <div className="brief-us-sector" role="group" aria-label={sector.name}>
      <p>{sector.name} {rated && <Rate value={sector.percent} />}</p>
      <div>{sector.stocks.map((stock) => <Shade key={stock.name} value={stock.percent}>{stock.name}<b><Rate value={stock.percent} /></b></Shade>)}</div>
    </div>
  );
}

export function MorningBoard({ board }: { readonly board: MarketBriefMorning }) {
  return (
    <>
      <div>
        {!board.overnight && <p className="brief-note">미국장이 쉬어 {dayTitle(board.session)}에 끝난 장입니다.</p>}
        <dl className="brief-gauges">
          {board.gauges.map((gauge) => {
            const text = gaugeText(gauge);
            return <div key={gauge.name}><dt>{gauge.name}</dt><dd>{text.value}<span className="brief-rate" data-tone={toneOf(gauge.change)}>{text.change}</span></dd></div>;
          })}
        </dl>
      </div>
      <BriefSection title="왜 이렇게 움직였나">
        <ol className="brief-causes">
          {board.why.map((cause) => <li key={cause.title}><h3 className="page-part-title">{cause.title}</h3><div><p>{cause.text} <Sources ids={cause.sources} /></p><Moves moves={cause.us} /></div></li>)}
        </ol>
      </BriefSection>
      <BriefSection title="간밤 소식과 이어진 국내 종목" note={`국내 등락률은 ${shortDay(board.priced)} 정규장 종가`}>
        <ul className="brief-linked">
          {board.linked.map((item) => (
            <li key={item.title}><h3 className="page-part-title">{item.title}</h3><div><p>{item.text} <Sources ids={item.sources} /></p><Moves moves={item.us} /></div><StockRates stocks={item.stocks} /></li>
          ))}
        </ul>
      </BriefSection>
      <BriefFlow flow={board.flow} />
      <BriefSection title="미국 업종" note="반도체와 대형 기술주, 평소보다 크게 움직인 업종">
        {board.sectors.map((sector) => <UsSector key={sector.name} sector={sector} rated={false} />)}
        <div className="brief-two">{board.standouts.map((sector) => <UsSector key={sector.name} sector={sector} rated />)}</div>
      </BriefSection>
      {board.voices.length > 0 && (
        <BriefSection title="월가의 풀이">
          <ul className="brief-notes">{board.voices.map((voice) => <li key={`${voice.name}${voice.text}`}><b>{voice.name}<small>{voice.firm}</small></b><p>{voice.text} <Sources ids={voice.sources} /></p></li>)}</ul>
        </BriefSection>
      )}
      <Notes title="그 밖의 소식" notes={board.rest} />
      <Schedule events={board.schedule} />
    </>
  );
}
