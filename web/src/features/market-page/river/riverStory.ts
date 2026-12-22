import { endsWithFinalConsonant } from "../../../lib/josa";
import { formatEok, signedEok, signedRate } from "../marketFormat";
import { eokPerDropOf, RIVER_INVESTOR_LABEL, RIVER_INVESTORS, type InvestorAmounts, type RiverFocus, type RiverInvestor, type RiverLayout, type RiverSector } from "./riverModel";

type NamedInvestor = Exclude<RiverInvestor, "other">;
const NAMED: readonly NamedInvestor[] = ["foreign", "institution", "individual"];

export const subject = (word: string): string => `${word}${endsWithFinalConsonant(word) ? "이" : "가"}`;
export const topic = (word: string): string => `${word}${endsWithFinalConsonant(word) ? "은" : "는"}`;
export const object = (word: string): string => `${word}${endsWithFinalConsonant(word) ? "을" : "를"}`;
export const joined = (word: string): string => `${word}${endsWithFinalConsonant(word) ? "과" : "와"}`;

const worth = (eok: number): string => `${formatEok(Math.abs(Math.round(eok)))} 원어치`;

const NEARLY_ALL = 0.9;
const MAX_NAMED_BUYERS = 2;

export interface RiverHeadline {
  readonly seller: NamedInvestor;
  readonly buyers: readonly [RiverInvestor, ...RiverInvestor[]];
  readonly boughtNearlyAll: boolean;
  readonly soldText: string;
}

export function headlineOf(total: InvestorAmounts): RiverHeadline | null {
  const seller = NAMED.toSorted((a, b) => total[a] - total[b])[0]!;
  const [largest, ...others] = RIVER_INVESTORS.filter((investor) => Math.round(total[investor]) > 0).toSorted((a, b) => total[b] - total[a]);
  if (Math.round(total[seller]) >= 0 || largest === undefined) return null;
  const soldText = worth(total[seller]);
  const enough = -total[seller] * NEARLY_ALL;
  let bought = total[largest];
  const buyers: [RiverInvestor, ...RiverInvestor[]] = [largest];
  for (const investor of others) {
    if (bought >= enough || buyers.length === MAX_NAMED_BUYERS) break;
    buyers.push(investor);
    bought += total[investor];
  }
  return bought >= enough ? { seller, buyers, boughtNearlyAll: true, soldText } : { seller, buyers: [largest], boughtNearlyAll: false, soldText };
}

export function leadOf(marketLabel: string, buyer: RiverInvestor, sectors: readonly RiverSector[]): string | null {
  let rising = 0;
  let falling = 0;
  for (const sector of sectors) {
    if (sector.changeRate > 0) rising += sector.net[buyer];
    else if (sector.changeRate < 0) falling += sector.net[buyer];
  }
  const who = `${marketLabel}에서 ${topic(RIVER_INVESTOR_LABEL[buyer])}`;
  const ended = (eok: number) => (eok >= 0 ? "샀습니다" : "팔았습니다");
  const [fell, rose] = [Math.round(falling) !== 0, Math.round(rising) !== 0];
  if (!fell && !rose) return null;
  if (!fell) return `${who} 오른 업종을 ${worth(rising)} ${ended(rising)}.`;
  if (!rose) return `${who} 내린 업종을 ${worth(falling)} ${ended(falling)}.`;
  if (falling >= 0 === rising >= 0) return `${who} 내린 업종을 ${worth(falling)}, 오른 업종도 ${worth(rising)} ${ended(rising)}.`;
  return `${who} 내린 업종을 ${worth(falling)} ${falling >= 0 ? "사고" : "팔고"}, 오른 업종을 ${worth(rising)} ${ended(rising)}.`;
}

export interface ReadoutPart {
  readonly text: string;
  readonly strong?: boolean;
  readonly tone?: "up" | "down" | "flat";
}

const toned = (eok: number): ReadoutPart => ({ text: signedEok(Math.round(eok)), strong: true, tone: eok > 0 ? "up" : eok < 0 ? "down" : "flat" });

function sectorReadout(sector: RiverSector): ReadoutPart[] {
  return [
    { text: `${sector.name} ${signedRate(sector.changeRate)}`, strong: true },
    { text: ` 거래대금 ${formatEok(sector.tradeValueEok)}` },
    ...NAMED.flatMap((investor): ReadoutPart[] => [{ text: `, ${RIVER_INVESTOR_LABEL[investor]} ` }, toned(sector.net[investor])]),
    ...(sector.members.length > 0 ? [{ text: `. ${sector.members.join(", ")}` }] : []),
  ];
}

function investorReadout(layout: RiverLayout, investor: RiverInvestor, side: "sell" | "buy", total: InvestorAmounts): ReadoutPart[] {
  const top = layout.streams
    .filter((stream) => stream.investor === investor && stream.side === side && stream.block.sector.members.length === 0)
    .toSorted((a, b) => b.amountEok - a.amountEok)
    .slice(0, 3)
    .map((stream) => `${stream.block.sector.name} ${formatEok(Math.round(stream.amountEok))}`);
  return [
    { text: `${subject(RIVER_INVESTOR_LABEL[investor])} 많이 ${side === "sell" ? "판" : "산"} 업종`, strong: true },
    { text: ` ${top.join(", ")}. 전체 합계 ` },
    toned(total[investor]),
  ];
}

export function readoutOf(layout: RiverLayout, focus: RiverFocus | null, total: InvestorAmounts): ReadoutPart[] {
  const sector = layout.blocks.find((block) => block.sector.code === focus?.code)?.sector;
  if (focus?.investor !== undefined && focus.side !== undefined) {
    if (sector === undefined) return investorReadout(layout, focus.investor, focus.side, total);
    const verb = focus.side === "sell" ? "팔았습니다" : "샀습니다";
    return [{ text: `${subject(RIVER_INVESTOR_LABEL[focus.investor])} ${object(sector.name)} ${worth(sector.net[focus.investor])} ${verb}.`, strong: true }];
  }
  if (sector !== undefined) return sectorReadout(sector);
  return [{ text: `왼쪽은 판 쪽, 오른쪽은 산 쪽입니다. 점 하나가 약 ${eokPerDropOf(layout)}억 원이고, 가운데 업종은 위로 갈수록 많이 올랐습니다.` }];
}
