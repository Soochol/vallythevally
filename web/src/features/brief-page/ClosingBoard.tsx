import type { MarketBriefClosingBell } from "../../api/generated/MarketBriefClosingBell";
import type { MarketBriefMarketDay } from "../../api/generated/MarketBriefMarketDay";
import type { MarketBriefSurge } from "../../api/generated/MarketBriefSurge";
import { formatCount, formatLevel } from "../market-page/marketFormat";
import { TableHead } from "../ui/ColHead";
import { BriefFlow } from "./BriefFlow";
import { BriefSection, Issues, Notes, Rate, Sources, StockName, StockRates, TableSection, Won } from "./BriefParts";

function MarketDay({ name, day }: { readonly name: string; readonly day: MarketBriefMarketDay }) {
  return (
    <div className="brief-market" role="group" aria-label={name}>
      <p className="brief-note">{name}</p>
      <p className="brief-level">{formatLevel(day.level)} <Rate value={day.percent} /></p>
      <div className="brief-breadth" aria-hidden="true"><i data-tone="up" style={{ flexGrow: day.rising }} /><i data-tone="down" style={{ flexGrow: day.falling }} /></div>
      <p className="brief-note">오른 종목 {formatCount(day.rising)} · 내린 종목 {formatCount(day.falling)} · 상한가 {formatCount(day.upperLimit)}</p>
      <p className="brief-moves"><span>개인 <Won eok={day.individualEok} /></span><span>외국인 <Won eok={day.foreignEok} /></span><span>기관 <Won eok={day.institutionEok} /></span></p>
    </div>
  );
}

function Surges({ surges }: { readonly surges: readonly MarketBriefSurge[] }) {
  if (surges.length === 0) return null;
  const told = surges.filter(({ text }) => text !== null);
  const untold = surges.filter(({ text }) => text === null);
  return (
    <BriefSection title="크게 오른 종목">
      {told.length > 0 && (
        <table className="brief-table">
          <TableHead><tr><th scope="col">종목</th><th scope="col" data-align="end">등락률</th><th scope="col">까닭</th></tr></TableHead>
          <tbody>{told.map((surge) => <tr key={surge.code}><th scope="row"><StockName {...surge} /></th><td><Rate value={surge.percent} /></td><td data-reason="">{surge.text} <Sources ids={surge.sources} /></td></tr>)}</tbody>
        </table>
      )}
      {untold.length > 0 && <div><p className="brief-note">까닭을 전한 기사를 찾지 못한 종목</p><div className="brief-untold"><StockRates stocks={untold} /></div></div>}
    </BriefSection>
  );
}

export function ClosingBoard({ board }: { readonly board: MarketBriefClosingBell }) {
  return (
    <>
      <div className="brief-two"><MarketDay name="코스피" day={board.kospi} /><MarketDay name="코스닥" day={board.kosdaq} /></div>
      <BriefFlow flow={board.flow} />
      <Issues title="오늘의 핵심" issues={board.issues} />
      <Notes title="그 밖의 움직임" notes={board.rest} />
      <div className="brief-two">
        <Surges surges={board.surges} />
        <TableSection title="올랐다가 식은 종목" columns={["종목", "장중 최고", "종가"]} rows={board.cooledStocks.map((stock) => ({ key: stock.code, cells: [<StockName {...stock} />, <Rate value={stock.high} />, <Rate value={stock.close} />] }))} />
      </div>
    </>
  );
}
