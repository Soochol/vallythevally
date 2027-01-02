import type { MarketBriefBuying } from "../../api/generated/MarketBriefBuying";
import type { MarketBriefEvening } from "../../api/generated/MarketBriefEvening";
import { BriefSection, CompanyNotes, Issues, Rate, Schedule, StockName, TableSection, Won } from "./BriefParts";
import { streakText } from "./briefModel";

const buyingRows = (rows: readonly MarketBriefBuying[]) => rows.map(({ name, days, netEok }) => ({ key: name, cells: [name, streakText(days), <Won eok={netEok} />] as const }));

export function EveningBoard({ board }: { readonly board: MarketBriefEvening }) {
  return (
    <>
      <Issues title="마감 뒤 핵심" issues={board.issues} />
      {board.rest.length > 0 && (
        <BriefSection title="마감 뒤 공시와 소식" note="등락률은 정규장 종가 → 저녁 거래 마지막 값">
          {board.rest.map(({ name, notes }) => <div key={name} className="brief-group"><h3>{name}</h3><CompanyNotes notes={notes} /></div>)}
        </BriefSection>
      )}
      <div className="brief-two">
        <TableSection title="며칠째 오른 테마" columns={["테마", "이어진 날", "그동안"]} rows={board.streaks.map(({ theme, days, percent }) => ({ key: theme, cells: [theme, streakText(days), <Rate value={percent} />] }))} />
        <TableSection title="방향이 바뀐 테마" columns={["테마", "전 거래일", "오늘"]} rows={board.turned.map(({ theme, before, now }) => ({ key: theme, cells: [theme, <Rate value={before} />, <Rate value={now} />] }))} />
        <TableSection title="외국인이 계속 산 종목" columns={["종목", "이어진 날", "순매수"]} rows={buyingRows(board.foreignBuying)} />
        <TableSection title="기관이 계속 산 종목" columns={["종목", "이어진 날", "순매수"]} rows={buyingRows(board.institutionBuying)} />
        <TableSection title="저녁에 움직인 종목" columns={["종목", "정규장 종가", "저녁"]} rows={board.eveningStocks.map((stock) => ({ key: stock.code, cells: [<StockName {...stock} />, <Rate value={stock.close} />, <Rate value={stock.evening} />] }))} />
        <Schedule events={board.schedule} />
      </div>
    </>
  );
}
