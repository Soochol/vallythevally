import type { ReactNode } from "react";
import type { MarketBriefBuying } from "../../api/generated/MarketBriefBuying";
import type { MarketBriefEvening } from "../../api/generated/MarketBriefEvening";
import { toneOf } from "../market-page/marketFormat";
import { TableHead } from "../ui/ColHead";
import { BriefSection, NewsRows, Rate, Schedule, Shade, StockName } from "./BriefParts";
import { streakText, wonText } from "./briefModel";

const MARKET_NAME = { kospi: "코스피", kosdaq: "코스닥" } as const;
const INVESTORS = [["individualEok", "개인"], ["foreignEok", "외국인"], ["institutionEok", "기관"]] as const;

function ThemeDays({ theme, daily, children }: { readonly theme: string; readonly daily: readonly (number | null)[]; readonly children: ReactNode }) {
  return (
    <li>
      <b>{theme}</b>
      <span className="brief-cells" aria-hidden="true">{daily.map((percent, index) => (percent === null ? <span key={index} /> : <Shade key={index} value={percent} />))}</span>
      <span>{children}</span>
    </li>
  );
}

function Buying({ title, rows }: { readonly title: string; readonly rows: readonly MarketBriefBuying[] }) {
  return (
    <section aria-label={title}>
      <h3 className="page-part-title">{title}</h3>
      <ul className="brief-buying">{rows.map((row) => <li key={row.name}><b>{row.name}</b><span>{streakText(row.days)}</span><span>{wonText(row.netEok)}</span></li>)}</ul>
    </section>
  );
}

export function EveningBoard({ board, date }: { readonly board: MarketBriefEvening; readonly date: string }) {
  return (
    <>
      <BriefSection title="며칠째 이어지는 것" said={board.streak} note="칸 하나가 하루이고, 왼쪽부터 최근 10거래일입니다.">
        <ul className="brief-themes">{board.streaks.map((row) => <ThemeDays key={row.theme} {...row}>{streakText(row.days)} <Rate value={row.percent} /></ThemeDays>)}</ul>
        {board.turned.length > 0 && <h3 className="page-part-title">오늘 방향이 바뀐 테마</h3>}
        <ul className="brief-themes">{board.turned.map((row) => <ThemeDays key={row.theme} {...row}><Rate value={row.before} /> → <Rate value={row.now} /></ThemeDays>)}</ul>
      </BriefSection>
      <BriefSection title="저녁에 더 움직인 종목" said={board.evening}>
        <table className="brief-table">
          <TableHead><tr><th scope="col">종목</th><th scope="col" data-align="end">정규장 종가</th><th scope="col" data-align="end">저녁</th></tr></TableHead>
          <tbody>{board.eveningStocks.map((stock) => <tr key={stock.code}><th scope="row"><StockName {...stock} /></th><td><Rate value={stock.close} /></td><td><Rate value={stock.evening} /></td></tr>)}</tbody>
        </table>
      </BriefSection>
      <BriefSection title="하루 최종 수급" said={board.flows}>
        <div className="brief-two">
          {board.totals.map((total) => (
            <dl key={total.market} className="brief-gauges" aria-label={`${MARKET_NAME[total.market]} 순매수`}>
              {INVESTORS.map(([field, name]) => <div key={field}><dt>{MARKET_NAME[total.market]} {name}</dt><dd><span className="brief-rate" data-tone={toneOf(total[field])}>{wonText(total[field])}</span></dd></div>)}
            </dl>
          ))}
        </div>
        <div className="brief-two">
          <Buying title="외국인이 계속 산 종목" rows={board.foreignBuying} />
          <Buying title="기관이 계속 산 종목" rows={board.institutionBuying} />
        </div>
      </BriefSection>
      {board.filings.length > 0 && <BriefSection title="마감 뒤 나온 공시"><NewsRows items={board.filings} /></BriefSection>}
      {board.news.length > 0 && <BriefSection title="마감 뒤 새 소식"><NewsRows items={board.news} /></BriefSection>}
      <BriefSection title="다음 장까지" said={board.next}><Schedule events={board.schedule.filter((event) => event.day > date)} date={date} /></BriefSection>
    </>
  );
}
