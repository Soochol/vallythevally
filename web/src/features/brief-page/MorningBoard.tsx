import type { MarketBriefMorning } from "../../api/generated/MarketBriefMorning";
import type { MarketBriefUsSector } from "../../api/generated/MarketBriefUsSector";
import { toneOf } from "../market-page/marketFormat";
import { BriefSection, NewsRows, Rate, Schedule, Shade, Sources, StockName } from "./BriefParts";
import { gaugeText, shortDay } from "./briefModel";

function UsSector({ sector, rated }: { readonly sector: MarketBriefUsSector; readonly rated: boolean }) {
  return (
    <div className="brief-us-sector" role="group" aria-label={sector.name}>
      <p>{sector.name} {rated && <Rate value={sector.percent} />}</p>
      <div>{sector.stocks.map((stock) => <Shade key={stock.name} value={stock.percent}>{stock.name}<b><Rate value={stock.percent} /></b></Shade>)}</div>
    </div>
  );
}

export function MorningBoard({ board, date }: { readonly board: MarketBriefMorning; readonly date: string }) {
  return (
    <>
      <BriefSection title={board.overnight ? "간밤의 미국장" : "지난 미국장"} said={board.us} note={board.overnight ? undefined : `미국장이 쉬어 ${shortDay(board.session)}요일에 끝난 장입니다.`}>
        <dl className="brief-gauges">
          {board.gauges.map((gauge) => {
            const text = gaugeText(gauge);
            return <div key={gauge.name}><dt>{gauge.name}</dt><dd>{text.value}<span className="brief-rate" data-tone={toneOf(gauge.change)}>{text.change}</span></dd></div>;
          })}
        </dl>
        {board.sectors.map((sector) => <UsSector key={sector.name} sector={sector} rated={false} />)}
        <h3 className="page-part-title">두드러진 업종</h3>
        <p className="brief-note">오름과 내림을 가리지 않고, 평소 움직임에 견줘 크게 움직인 네 곳입니다.</p>
        <div className="brief-two">{board.standouts.map((sector) => <UsSector key={sector.name} sector={sector} rated />)}</div>
        {board.movers.length > 0 && <h3 className="page-part-title">뉴스와 함께 움직인 종목</h3>}
        <ul className="brief-rows">
          {board.movers.map((mover) => (
            <li key={mover.name}><b>{mover.name} {mover.percent !== null && <Rate value={mover.percent} />}</b><p>{mover.text}</p><Sources ids={mover.sources} /></li>
          ))}
        </ul>
      </BriefSection>
      <BriefSection title="밤사이 뉴스"><NewsRows items={board.news} /></BriefSection>
      <BriefSection title="간밤 소식과 이어진 국내 종목" note="등락률은 지난 거래일 정규장 종가입니다.">
        <div className="brief-linked">
          {board.linked.map((item) => (
            <article key={item.title}>
              <h3 className="page-part-title">{item.title}</h3>
              <dl>
                <dt>간밤 소식</dt><dd>{item.news} <Sources ids={item.sources} /></dd>
                {item.also !== "" && <><dt>함께 볼 사실</dt><dd>{item.also}</dd></>}
                <dt>관련 종목</dt>
                <dd className="brief-linked-stocks">{item.stocks.map((stock) => <span key={stock.code}><StockName {...stock} /> {stock.percent !== null && <Rate value={stock.percent} />}</span>)}</dd>
              </dl>
            </article>
          ))}
        </div>
      </BriefSection>
      <BriefSection title="이번 주와 다음 주"><Schedule events={board.schedule} date={date} /></BriefSection>
    </>
  );
}
