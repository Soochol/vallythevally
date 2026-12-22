import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import { kstIsoDate } from "../../lib/kst";
import { formatEok, signedEok } from "../market-page/marketFormat";

export type FlowPartyId = "foreign" | "individual" | "institution" | "otherCorporation";

export interface FlowParty {
  readonly id: FlowPartyId;
  readonly label: string;
  readonly netEok: number;
}

const PARTY_LABEL: Readonly<Record<FlowPartyId, string>> = {
  foreign: "외국인",
  individual: "개인",
  institution: "기관",
  otherCorporation: "기타법인",
};

const party = (id: FlowPartyId, netEok: number): FlowParty => ({ id, label: PARTY_LABEL[id], netEok });

export function buildFlowParties(
  indexCard: MarketOverviewIndexCard | undefined,
  flowCard: MarketOverviewFlowCard | undefined,
): readonly FlowParty[] {
  const day = flowCard?.investors.status === "ok" ? flowCard.investors.value.at(-1) : undefined;
  const live = indexCard?.investors?.status === "ok" ? indexCard.investors.value : null;
  const totals = live ?? day;
  if (totals === undefined) return [];
  const receivedAt = indexCard?.context.receivedAt ?? null;
  const sameDay = live === null || (receivedAt !== null && day?.date === kstIsoDate(receivedAt));
  const other = sameDay ? day?.institutionDetailEok?.otherCorporation : undefined;
  return [
    party("foreign", Number(totals.foreignEok)),
    party("individual", Number(totals.individualEok)),
    party("institution", Number(totals.institutionEok)),
    ...(other === undefined ? [] : [party("otherCorporation", other)]),
  ].filter((entry) => Number.isFinite(entry.netEok) && Math.round(entry.netEok) !== 0);
}

const amountOf = (entry: FlowParty): string => `${formatEok(Math.abs(Math.round(entry.netEok)))}원`;
const finished = (entry: FlowParty): string => (entry.netEok < 0 ? "팔았습니다" : "샀습니다");

export function buildFlowTitle(parties: readonly FlowParty[]): string | null {
  const foreign = parties.find((entry) => entry.id === "foreign");
  const individual = parties.find((entry) => entry.id === "individual");
  if (foreign === undefined || individual === undefined) {
    const only = foreign ?? individual;
    return only === undefined ? null : `${only.label}이 ${amountOf(only)}을 ${finished(only)}`;
  }
  if (Math.sign(foreign.netEok) === Math.sign(individual.netEok)) return `외국인과 개인이 함께 ${finished(foreign)}`;
  const [seller, buyer] = foreign.netEok < 0 ? [foreign, individual] : [individual, foreign];
  return `${seller.label}이 ${amountOf(seller)}을 팔고 ${buyer.label}이 ${amountOf(buyer)}을 샀습니다`;
}

export const FLOW_WIDTH = 1360;
export const FLOW_LEFT = 214;
export const FLOW_RIGHT = 1146;
export const FLOW_MIDDLE = 680;

const LINE_STEP = 4.3;
const WAIST_STEP = 1.3;
const PARTY_GAP = 32;
const MARKET_GAP = 56;
const TOP_ROOM = 30;
const BOTTOM_TRIM = 40;
const LABEL_GAP = 18;
const BIG_LABEL_HEIGHT = 100;
const BIG_CAPTION_LINES = 50;
const MAX_LINES_PER_SIDE = 110;
const UNIT_STEPS_EOK: readonly number[] = [200, 500, 1000, 2000, 5000];

export interface FlowMarket {
  readonly id: string;
  readonly label: string;
  readonly parties: readonly FlowParty[];
}

export interface FlowBundle {
  readonly key: string;
  readonly partyId: FlowPartyId;
  readonly side: "sell" | "buy";
  readonly path: string;
  readonly label: string;
  readonly valueText: string;
  readonly big: boolean;
  readonly textX: number;
  readonly textY: number;
}

export interface FlowCaption {
  readonly id: string;
  readonly label: string;
  readonly y: number;
  readonly big: boolean;
}

export interface FlowDiagram {
  readonly height: number;
  readonly unitEok: number;
  readonly bundles: readonly FlowBundle[];
  readonly captions: readonly FlowCaption[];
}

const sideTotal = (parties: readonly FlowParty[], sign: number): number =>
  parties.reduce((sum, entry) => sum + (Math.sign(entry.netEok) === sign ? Math.abs(entry.netEok) : 0), 0);

export function flowUnitEok(markets: readonly FlowMarket[]): number {
  const heaviest = Math.max(0, ...markets.flatMap(({ parties }) => [sideTotal(parties, -1), sideTotal(parties, 1)]));
  return UNIT_STEPS_EOK.find((unit) => heaviest / unit <= MAX_LINES_PER_SIDE) ?? UNIT_STEPS_EOK[UNIT_STEPS_EOK.length - 1]!;
}

interface SizedParty {
  readonly entry: FlowParty;
  readonly lines: number;
}

const lineTotal = (parties: readonly SizedParty[]): number => parties.reduce((sum, { lines }) => sum + lines, 0);
const spanOf = (parties: readonly SizedParty[]): number => lineTotal(parties) * LINE_STEP + Math.max(0, parties.length - 1) * PARTY_GAP;

function bundlesOf(market: FlowMarket, side: "sell" | "buy", parties: readonly SizedParty[], top: number, centerY: number): readonly FlowBundle[] {
  const edge = side === "sell" ? FLOW_LEFT : FLOW_RIGHT;
  const reach = FLOW_MIDDLE - edge;
  const waistLines = lineTotal(parties);
  let y = top;
  let line = 0;
  return parties.map(({ entry, lines }) => {
    let path = "";
    for (let index = 0; index < lines; index += 1) {
      const edgeY = (y + (index + 0.5) * LINE_STEP).toFixed(1);
      const waistY = (centerY + (line - (waistLines - 1) / 2) * WAIST_STEP).toFixed(1);
      path += `M${edge} ${edgeY}C${edge + reach * 0.42} ${edgeY} ${edge + reach * 0.62} ${waistY} ${FLOW_MIDDLE} ${waistY}h${side === "sell" ? 1 : -1}`;
      line += 1;
    }
    const height = lines * LINE_STEP;
    const bundle: FlowBundle = {
      key: `${market.id}-${entry.id}`,
      partyId: entry.id,
      side,
      path,
      label: entry.label,
      valueText: signedEok(Math.round(entry.netEok)),
      big: height > BIG_LABEL_HEIGHT,
      textX: side === "sell" ? edge - LABEL_GAP : edge + LABEL_GAP,
      textY: y + height / 2,
    };
    y += height + PARTY_GAP;
    return bundle;
  });
}

export function buildFlowDiagram(markets: readonly FlowMarket[]): FlowDiagram {
  const unitEok = flowUnitEok(markets);
  const bundles: FlowBundle[] = [];
  const captions: FlowCaption[] = [];
  let y = TOP_ROOM;
  for (const market of markets) {
    if (market.parties.length === 0) continue;
    const sized = market.parties
      .map((entry) => ({ entry, lines: Math.max(1, Math.round(Math.abs(entry.netEok) / unitEok)) }))
      .toSorted((a, b) => Math.abs(b.entry.netEok) - Math.abs(a.entry.netEok));
    const sellers = sized.filter(({ entry }) => entry.netEok < 0);
    const buyers = sized.filter(({ entry }) => entry.netEok > 0);
    const box = Math.max(spanOf(sellers), spanOf(buyers));
    const waistLines = Math.max(lineTotal(sellers), lineTotal(buyers));
    const centerY = y + box / 2;
    bundles.push(
      ...bundlesOf(market, "sell", sellers, y + (box - spanOf(sellers)) / 2, centerY),
      ...bundlesOf(market, "buy", buyers, y + (box - spanOf(buyers)) / 2, centerY),
    );
    captions.push({ id: market.id, label: market.label, y: centerY - (waistLines * WAIST_STEP) / 2 - 16, big: waistLines > BIG_CAPTION_LINES });
    y += box + MARKET_GAP;
  }
  return { height: Math.max(0, y - BOTTOM_TRIM), unitEok, bundles, captions };
}
