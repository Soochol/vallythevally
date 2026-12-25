import { aboutWon, dayText } from "./etfText";
import { type MarketCaps, sideWon } from "./moveAmounts";
import { type MoveSide, netFunds, type StockMoves } from "./stockMoves";
import { object } from "../../../lib/josa";

export interface MovePeriod {
  readonly from: string;
  readonly to: string;
}

export function mostMoved(stocks: readonly StockMoves[], side: MoveSide): StockMoves | null {
  const lean = side === "bought" ? 1 : -1;
  const [first] = stocks
    .filter((stock) => stock[side].length > 0)
    .toSorted((a, b) => b[side].length - a[side].length || lean * (netFunds(b) - netFunds(a)));
  return first ?? null;
}

export function wonHeadline(stocks: readonly StockMoves[], caps: MarketCaps): string | null {
  const nets = stocks.map((stock) => ({ name: stock.name, won: sideWon(stock, "bought", caps) - sideWon(stock, "sold", caps) })).toSorted((a, b) => b.won - a.won);
  const amountText = ({ name, won }: { readonly name: string; readonly won: number }) => `${object(name)} 약 ${aboutWon(won)}`;
  const [most, least] = [nets.at(0), nets.at(-1)];
  const bought = most !== undefined && most.won > 0 ? amountText(most) : null;
  const sold = least !== undefined && least.won < 0 ? amountText(least) : null;
  if (bought !== null && sold !== null) return `액티브 ETF가 ${bought} 담고, ${sold} 덜어냈습니다`;
  if (bought !== null) return `액티브 ETF가 ${bought} 담았습니다`;
  return sold === null ? null : `액티브 ETF가 ${sold} 덜어냈습니다`;
}

export function wallHeadline(stocks: readonly StockMoves[]): string | null {
  const bought = mostMoved(stocks, "bought");
  const sold = mostMoved(stocks, "sold");
  if (bought !== null && sold !== null) {
    return `액티브 ETF ${bought.bought.length}개가 ${object(bought.name)} 담고, ${sold.sold.length}개가 ${object(sold.name)} 덜어냈습니다`;
  }
  if (bought !== null) return `액티브 ETF ${bought.bought.length}개가 ${object(bought.name)} 담았습니다`;
  if (sold !== null) return `액티브 ETF ${sold.sold.length}개가 ${object(sold.name)} 덜어냈습니다`;
  return null;
}

export function wallLead(stocks: readonly StockMoves[], period: MovePeriod | null): string {
  const count = (side: MoveSide) => stocks.filter((stock) => stock[side].length > 0).length;
  const whole = (side: MoveSide, kind: "added" | "removed") => stocks.filter((stock) => stock[side].some((move) => move.kind === kind)).length;
  const compared = period === null ? "" : `${dayText(period.from)}과 ${dayText(period.to)}의 구성을 비교했습니다. `;
  return `${compared}비중을 늘린 종목이 ${count("bought")}개(새로 담은 종목 ${whole("bought", "added")}개), 줄인 종목이 ${count("sold")}개(모두 덜어낸 종목 ${whole("sold", "removed")}개)입니다.`;
}
