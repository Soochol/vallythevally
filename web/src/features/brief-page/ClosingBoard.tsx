import type { MarketBriefClosingBell } from "../../api/generated/MarketBriefClosingBell";
import type { MarketBriefLeaders } from "../../api/generated/MarketBriefLeaders";
import type { MarketBriefMarketDay } from "../../api/generated/MarketBriefMarketDay";
import type { MarketBriefNetTrade } from "../../api/generated/MarketBriefNetTrade";
import type { MarketBriefSurge } from "../../api/generated/MarketBriefSurge";
import type { MarketBriefThemeDay } from "../../api/generated/MarketBriefThemeDay";
import { formatCount, formatLevel } from "../market-page/marketFormat";
import { TableHead } from "../ui/ColHead";
import { BriefFlow } from "./BriefFlow";
import { BriefSection, CompanyNotes, Issues, Rate, Sources, StockName, Won } from "./BriefParts";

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
  return (
    <BriefSection title="크게 오른 종목" note="장중 20% 이상 오른 종목 · 까닭이 빈 종목은 까닭을 전한 기사를 찾지 못함">
      <table className="brief-table">
        <TableHead><tr><th scope="col">종목</th><th scope="col" data-align="end">장중 최고</th><th scope="col" data-align="end">종가</th><th scope="col" data-reason="">까닭</th></tr></TableHead>
        <tbody>{surges.map((surge) => <tr key={surge.code}><th scope="row"><StockName {...surge} /></th><td><Rate value={surge.high} /></td><td><Rate value={surge.percent} /></td><td data-reason="">{surge.text} <Sources ids={surge.sources} /></td></tr>)}</tbody>
      </table>
    </BriefSection>
  );
}

function ThemeTable({ name, themes }: { readonly name: string; readonly themes: readonly MarketBriefThemeDay[] }) {
  if (themes.length === 0) return null;
  return (
    <table className="brief-table" aria-label={name}>
      <TableHead><tr><th scope="col">{name}</th><th scope="col" data-align="end">등락률</th><th scope="col" data-align="end">오른 종목</th></tr></TableHead>
      <tbody>
        {themes.map((theme) => (
          <tr key={theme.name}>
            <th scope="row">{theme.name}{theme.text !== null && <small>{theme.text} <Sources ids={theme.sources} /></small>}</th>
            <td><Rate value={theme.percent} /></td>
            <td>{theme.rising}/{theme.total}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const Trades = ({ rows }: { readonly rows: readonly MarketBriefNetTrade[] }) => <ul className="brief-rates">{rows.map((row) => <li key={row.code}><StockName {...row} /><Won eok={row.netEok} /></li>)}</ul>;

function Leaders({ leaders }: { readonly leaders: readonly MarketBriefLeaders[] }) {
  const traded = leaders.filter(({ bought, sold }) => bought.length + sold.length > 0);
  if (traded.length === 0) return null;
  return (
    <BriefSection title="많이 사고판 종목" note="위는 순매수, 아래는 순매도">
      <div className="brief-leaders">{traded.map(({ market, investor, bought, sold }) => <div key={`${market}${investor}`}><h3>{market} {investor}</h3><Trades rows={bought} /><Trades rows={sold} /></div>)}</div>
    </BriefSection>
  );
}

export function ClosingBoard({ board }: { readonly board: MarketBriefClosingBell }) {
  return (
    <>
      <div className="brief-two"><MarketDay name="코스피" day={board.kospi} /><MarketDay name="코스닥" day={board.kosdaq} /></div>
      <BriefFlow flow={board.flow} />
      <Issues title="오늘의 핵심" issues={board.issues} />
      <BriefSection title="오늘의 테마" note="테마마다 종목 등락률의 가운데 값">
        <div className="brief-two"><ThemeTable name="오른 테마" themes={board.themes.risen} /><ThemeTable name="내린 테마" themes={board.themes.fallen} /></div>
      </BriefSection>
      <Leaders leaders={board.leaders} />
      {board.company.length > 0 && <BriefSection title="장중 기업 소식"><CompanyNotes notes={board.company} /></BriefSection>}
      <Surges surges={board.surges} />
    </>
  );
}
