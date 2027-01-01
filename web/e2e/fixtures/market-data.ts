import type { Market } from "../../src/api/generated/Market";
import type { MarketBreadthCard } from "../../src/api/generated/MarketBreadthCard";
import type { MarketFearGreedCard } from "../../src/api/generated/MarketFearGreedCard";
import type { MarketFeatured } from "../../src/api/generated/MarketFeatured";
import type { MarketIndexMover } from "../../src/api/generated/MarketIndexMover";
import type { MarketLargeStock } from "../../src/api/generated/MarketLargeStock";
import type { MarketFeaturedList } from "../../src/api/generated/MarketFeaturedList";
import type { MarketNetLeaders } from "../../src/api/generated/MarketNetLeaders";
import type { MarketOverviewCreditCard } from "../../src/api/generated/MarketOverviewCreditCard";
import type { MarketOverviewDerivedCard } from "../../src/api/generated/MarketOverviewDerivedCard";
import type { MarketOverviewFlowCard } from "../../src/api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIndexCard } from "../../src/api/generated/MarketOverviewIndexCard";
import type { MarketOverviewIntradayFlow } from "../../src/api/generated/MarketOverviewIntradayFlow";
import type { MarketOverviewProCard } from "../../src/api/generated/MarketOverviewProCard";
import type { MarketOverviewPeriod } from "../../src/api/generated/MarketOverviewPeriod";
import type { MarketOverviewScope } from "../../src/api/generated/MarketOverviewScope";
import type { MarketOverviewSectorsCard } from "../../src/api/generated/MarketOverviewSectorsCard";
import type { MarketOverviewStreak } from "../../src/api/generated/MarketOverviewStreak";
import type { MarketOverviewStreaksCard } from "../../src/api/generated/MarketOverviewStreaksCard";
import type { MarketOverviewThemesCard } from "../../src/api/generated/MarketOverviewThemesCard";
import type { MarketOverviewTurnoverCard } from "../../src/api/generated/MarketOverviewTurnoverCard";
import type { NetLeaderInvestor } from "../../src/api/generated/NetLeaderInvestor";
import type { NetLeaderPeriod } from "../../src/api/generated/NetLeaderPeriod";
import type { RankingPage } from "../../src/api/generated/RankingPage";
import type { RankingRequest } from "../../src/api/generated/RankingRequest";
import type { RankingRow } from "../../src/api/generated/RankingRow";
import type { FixtureReply, Scenario } from "./scenario";

type Wire<T> = T extends bigint ? number : T extends readonly (infer U)[] ? Wire<U>[] : T extends object ? { [K in keyof T]: Wire<T[K]> } : T;

const RECEIVED_AT = 1_794_186_000;

const context = (market: Market) => ({ market, phase: "regular", receivedAt: RECEIVED_AT, source: "kiwoom" }) as const;
const part = <T>(value: T) => ({ status: "ok", value }) as const;

const NAMES: Record<Market, string> = { kospi: "코스피", kosdaq: "코스닥" };

export const MARKET_INDEX_LEVEL: Record<Market, number> = { kospi: 2650.12, kosdaq: 850.5 };

const index = (market: Market): Wire<MarketOverviewIndexCard> => ({
  context: context(market),
  index: part(
    market === "kospi"
      ? { code: "001", name: NAMES.kospi, level: MARKET_INDEX_LEVEL.kospi, changeRate: 0.85, breadth: { rising: 520, flat: 60, falling: 310, upperLimit: 3, lowerLimit: 1 }, tradeValueEok: 85_000, volatility: { level: 18.4, changeRate: -1.2 } }
      : { code: "101", name: NAMES.kosdaq, level: MARKET_INDEX_LEVEL.kosdaq, changeRate: -0.3, breadth: { rising: 800, flat: 80, falling: 900, upperLimit: 5, lowerLimit: 2 }, tradeValueEok: 60_000, volatility: null },
  ),
  investors: part(
    market === "kospi"
      ? { individualEok: -15_600, foreignEok: 12_480, institutionEok: 3_120 }
      : { individualEok: 640, foreignEok: -640, institutionEok: 0 },
  ),
});

export const indexCardWithInvestors = (
  market: Market,
  investors: Wire<MarketOverviewIndexCard>["investors"],
  phase: Wire<MarketOverviewIndexCard>["context"]["phase"] = "regular",
): Wire<MarketOverviewIndexCard> => {
  const card = index(market);
  const next: Wire<MarketOverviewIndexCard> = {
    context: { ...card.context, phase },
    index: card.index,
  };
  if (investors !== undefined) {
    next.investors = investors;
  }
  return next;
};

export const indexCardWithoutBreadth = (market: Market): Wire<MarketOverviewIndexCard> => {
  const card = index(market);
  if (card.index.status !== "ok") return card;
  return { ...card, index: part({ ...card.index.value, breadth: { rising: null, flat: null, falling: null, upperLimit: null, lowerLimit: null } }) };
};

const INDEX_CHANGE_RATE: Record<Market, number> = { kospi: 0.85, kosdaq: -0.3 };
const INDEX_SYMBOLS: Record<string, Market> = { "IDX:001": "kospi", "IDX:101": "kosdaq" };
const KST_OFFSET_SECONDS = 9 * 3_600;
const SESSION_OPEN_SECONDS = 9 * 3_600;
const SESSION_CLOSE_SECONDS = 15.5 * 3_600;

export function indexMinuteBarsBaseline(url: URL, method: string, nowMs: number): FixtureReply | null {
  const market = INDEX_SYMBOLS[url.searchParams.get("symbol") ?? ""];
  if (method !== "GET" || url.pathname !== "/api/bars" || market === undefined) return null;
  if (url.searchParams.get("period") !== "1m" || url.searchParams.has("before") || url.searchParams.has("venue")) return null;
  const nowSec = Math.floor(nowMs / 1000);
  const dayStart = Math.floor((nowSec + KST_OFFSET_SECONDS) / 86_400) * 86_400 - KST_OFFSET_SECONDS;
  const open = dayStart + SESSION_OPEN_SECONDS;
  const last = Math.max(open, Math.min(Math.floor(nowSec / 60) * 60, dayStart + SESSION_CLOSE_SECONDS));
  const level = MARKET_INDEX_LEVEL[market];
  const previousClose = level / (1 + INDEX_CHANGE_RATE[market] / 100);
  const swing = Math.abs(level - previousClose);
  const total = Math.max(1, (last - open) / 60);
  const bars = Array.from({ length: (last - open) / 60 + 1 }, (_, minute) => {
    const progress = minute / total;
    const close = previousClose + (level - previousClose) * progress + Math.sin(minute / 9) * swing * 0.35 * (1 - progress);
    return { t: open + minute * 60, o: close, h: close + swing * 0.02, l: close - swing * 0.02, c: close, v: 1_000 };
  });
  return { body: { symbol: url.searchParams.get("symbol"), venue: null, period: "1m", bars, current: null, nextBefore: null, seq: null } };
}

export const SECTOR_NAMES: Record<Market, readonly [string, string, string]> = { kospi: ["전기전자", "금융업", "의약품"], kosdaq: ["반도체", "제약", "IT부품"] };

export const SECTOR_CODES: Record<Market, readonly [string, string, string]> = { kospi: ["013", "021", "009"], kosdaq: ["213", "221", "224"] };

const EXTRA_SECTOR_NAMES = ["화학", "철강금속", "기계", "운수장비", "유통업", "음식료품", "건설업", "통신업", "전기가스업", "증권", "보험"] as const;

const extraSectorCode = (market: Market, at: number): string => `${market === "kospi" ? "0" : "2"}${String(40 + at)}`;

const sectors = (market: Market): Wire<MarketOverviewSectorsCard> => {
  const [a, b, c] = SECTOR_NAMES[market];
  const [codeA, codeB, codeC] = SECTOR_CODES[market];
  const flowOf = (code: string, name: string, wholeMarket: boolean, individualEok: number, foreignEok: number, institutionEok: number) => ({ code, name, wholeMarket, individualEok, foreignEok, institutionEok });
  return {
    context: context(market),
    sectors: part([
      { code: codeA, name: a, level: 900.1, changeRate: 2.1, tradeValueEok: 30_000, partOf: null },
      { code: codeB, name: b, level: 700.2, changeRate: -0.8, tradeValueEok: 12_000, partOf: null },
      { code: codeC, name: c, level: 500.3, changeRate: 0.4, tradeValueEok: 6_000, partOf: null },
      ...EXTRA_SECTOR_NAMES.map((name, at) => ({ code: extraSectorCode(market, at), name: `${name}`, level: 400 + at, changeRate: 1.8 - at * 0.25, tradeValueEok: 5_000 - at * 300, partOf: null })),
    ]),
    flows: part([
      flowOf("001", `${NAMES[market]} 종합`, true, -1_200, 800, 400),
      flowOf(codeA, a, false, -700, 1_500, -800),
      flowOf(codeB, b, false, 300, -200, -100),
      flowOf(codeC, c, false, 50, 20, -70),
      ...EXTRA_SECTOR_NAMES.map((name, at) => flowOf(extraSectorCode(market, at), name, false, at * 10 - 40, 60 - at * 9, at * 3 - 15)),
    ]),
  };
};

const DETAIL_KEYS = ["financialInvestment", "investmentTrust", "pensionFund", "privateFund", "insurance", "bank", "otherFinancial", "state", "otherCorporation"] as const;

const detailOf = (step: number) =>
  Object.fromEntries(DETAIL_KEYS.map((key, at) => [key, (at - 4) * step * 10])) as Wire<MarketOverviewIntradayFlow>["points"][number]["institutionDetailEok"];

const flow = (market: Market, period: MarketOverviewPeriod): Wire<MarketOverviewFlowCard> => ({
  context: context(market),
  period,
  investors: part([
    { date: "2026-11-05", individualEok: 500, foreignEok: -300, institutionEok: -200, institutionDetailEok: detailOf(1) },
    { date: "2026-11-06", individualEok: -100, foreignEok: 600, institutionEok: -500, institutionDetailEok: detailOf(2) },
    { date: "2026-11-09", individualEok: -400, foreignEok: 100, institutionEok: 300, institutionDetailEok: detailOf(3) },
  ]),
  program: part([
    { date: "2026-11-06", arbitrageEok: 10, nonArbitrageEok: 90, totalEok: 100 },
    { date: "2026-11-09", arbitrageEok: -20, nonArbitrageEok: 50, totalEok: 30 },
  ]),
  ...(market === "kospi"
    ? {
        futures: part({
          index: "kospi200" as const,
          coverageDays: 3,
          days: [
            { date: "2026-11-05", individualEok: 120, foreignEok: -250, institutionEok: 130, individualContracts: 210, foreignContracts: -430, institutionContracts: 220 },
            { date: "2026-11-06", individualEok: -80, foreignEok: 420, institutionEok: -340, individualContracts: -140, foreignContracts: 730, institutionContracts: -590 },
            { date: "2026-11-09", individualEok: -200, foreignEok: 310, institutionEok: -110, individualContracts: -350, foreignContracts: 540, institutionContracts: -190 },
          ],
        }),
      }
    : {}),
});

const intraday = (market: Market): Wire<MarketOverviewIntradayFlow> => ({
  context: context(market),
  day: "2026-11-09",
  ...(market === "kospi"
    ? {
        futuresQuote: {
          contractCode: "A01612",
          contractMonth: "202612",
          price: 562.45,
          basePrice: 560.0,
          change: 2.45,
          changeRate: 0.4375,
          basis: 1.15,
          openInterest: 312_480,
          volume: 214_906,
        },
      }
    : {}),
  points: [
    { at: 1_794_182_400, individualEok: 0, foreignEok: 0, institutionEok: 0, programEok: 0 },
    { at: 1_794_182_460, individualEok: 120, foreignEok: -60, institutionEok: -30, programEok: 15 },
    { at: 1_794_182_520, individualEok: 260, foreignEok: -150, institutionEok: -40, programEok: null },
    { at: 1_794_182_580, individualEok: 310, foreignEok: -210, institutionEok: 20, programEok: 40 },
  ].map((point, step) => ({
    ...point,
    ...(market === "kospi" ? {} : { individualEok: Math.round(point.individualEok * 0.4), foreignEok: Math.round(point.foreignEok * 0.4), institutionEok: Math.round(point.institutionEok * 0.4) }),
    institutionDetailEok: Object.fromEntries(DETAIL_KEYS.map((key, at) => [key, (at - 4) * step * 10])) as Wire<MarketOverviewIntradayFlow>["points"][number]["institutionDetailEok"],
    programArbitrageEok: step * 5,
    programNonArbitrageEok: step * 12 - 4,
    ...(market === "kospi"
      ? {
          futuresPrice: Number((560.2 + step * 0.75).toFixed(2)),
          futuresForeignEok: step * -70,
          futuresInstitutionEok: step * 45,
          futuresIndividualEok: step * 25,
          futuresForeignContracts: step * -120,
          futuresInstitutionContracts: step * 80,
          futuresIndividualContracts: step * 40,
        }
      : {}),
  })),
});

const turnover = (market: Market, period: MarketOverviewPeriod): Wire<MarketOverviewTurnoverCard> => ({
  context: context(market),
  period,
  days: part([
    { date: "2026-11-05", tradeValueEok: 70_000 },
    { date: "2026-11-06", tradeValueEok: 82_000 },
    { date: "2026-11-09", tradeValueEok: 91_000 },
  ]),
});

const CREDIT_BASE: Record<Market, number> = { kospi: 190_000, kosdaq: 61_000 };

const credit = (market: Market, period: MarketOverviewPeriod): Wire<MarketOverviewCreditCard> => ({
  market,
  period,
  days: ["2026-11-04", "2026-11-05", "2026-11-06"].map((date, index) => ({ date, balanceEok: CREDIT_BASE[market] + index * 600 })),
});

const streak = (code: string, name: string, days: number): Wire<MarketOverviewStreak> => ({ code, name, days, netEok: days * 40, netShares: days * 1000, periodChangeRate: days * 0.5 });

const streaks = (market: Market): Wire<MarketOverviewStreaksCard> => {
  const [buyF, buyI, sellF, sellI] = market === "kospi" ? ["삼성물산", "SK하이닉스", "LG화학", "기아"] : ["에코프로", "알테오젠", "리노공업", "HPSP"];
  const [buyFCode, buyICode, sellFCode, sellICode] = market === "kospi" ? ["028260", "000660", "051910", "000270"] : ["086520", "196170", "058470", "403870"];
  return {
    context: context(market),
    buying: part({ foreign: [streak(buyFCode!, buyF!, 5)], institution: [streak(buyICode!, buyI!, 3)] }),
    selling: part({ foreign: [streak(sellFCode!, sellF!, -4)], institution: [streak(sellICode!, sellI!, -2)] }),
  };
};

const derived = (scope: MarketOverviewScope): Wire<MarketOverviewDerivedCard> => {
  const scale = scope === "all" ? 1 : scope === "kospi" ? 0.45 : 0.55;
  const counts = [18, 64, 210, 420, 480, 560, 310, 112, 26].map((value) => Math.max(1, Math.round(value * scale)));
  const total = counts.reduce((sum, count) => sum + count, 0);
  const labels = ["≤-10%", "-10~-5%", "-5~-2%", "-2~-0.5%", "-0.5~+0.5%", "+0.5~+2%", "+2~+5%", "+5~+10%", "≥+10%"];

  const krxEok = scope === "kosdaq" ? 48_000 : scope === "kospi" ? 71_000 : 119_000;
  const nxtEok = scope === "kosdaq" ? 12_000 : scope === "kospi" ? 14_000 : 26_000;
  const krxPct = Math.round((krxEok / (krxEok + nxtEok)) * 1000) / 10;
  const nxtPct = Math.round((100 - krxPct) * 10) / 10;

  return {
    scope,
    phase: "regular",
    receivedAt: RECEIVED_AT,
    histogram: part(
      labels.map((label, idx) => ({
        label,
        count: counts[idx]!,
        sharePct: Math.round((counts[idx]! / total) * 1000) / 10,
      })),
    ),
    venueShare: part({
      krxTradeValueEok: krxEok,
      nxtTradeValueEok: nxtEok,
      krxRatioPct: krxPct,
      nxtRatioPct: nxtPct,
    }),
    maThrust: part({
      asOf: "2026-11-09",
      totalStocks: total,
      above5Pct: scope === "kosdaq" ? 46.2 : 62.4,
      above20Pct: scope === "kosdaq" ? 41.8 : 58.6,
      above60Pct: scope === "kosdaq" ? 39.5 : 54.1,
      above200Pct: scope === "kosdaq" ? 34.0 : 49.8,
      history20d: [
        { date: "2026-11-03", above20Pct: 48.2 },
        { date: "2026-11-04", above20Pct: 51.0 },
        { date: "2026-11-05", above20Pct: 53.4 },
        { date: "2026-11-06", above20Pct: 56.1 },
        { date: "2026-11-09", above20Pct: scope === "kosdaq" ? 41.8 : 58.6 },
      ],
    }),
  };
};

const themes = (): Wire<MarketOverviewThemesCard> => ({
  phase: "regular",
  receivedAt: RECEIVED_AT,
  source: "kiwoom",
  themes: part([
    { code: "301", name: "HBM·AI반도체", stockCount: 24, changeRate: 3.45, periodReturn: 8.2, rising: 21, falling: 2, leaders: ["SK하이닉스", "삼성전자"] },
    { code: "302", name: "2차전지 소재", stockCount: 18, changeRate: 1.85, periodReturn: 4.1, rising: 14, falling: 3, leaders: ["에코프로", "LG화학"] },
    { code: "303", name: "바이오 신약", stockCount: 15, changeRate: -0.92, periodReturn: -1.4, rising: 4, falling: 10, leaders: ["알테오젠"] },
    ...["조선·방산", "로봇", "원전", "화장품", "게임", "엔터", "철강", "리츠", "해운"].map((name, at) => ({ code: String(310 + at), name, stockCount: 10 + at, changeRate: 1.5 - at * 0.35, periodReturn: 2 - at, rising: 8 - at, falling: at + 1, leaders: [`${name} 대표`] })),
  ]),
});

const pro = (scope: MarketOverviewScope): Wire<MarketOverviewProCard> => {
  const isKosdaq = scope === "kosdaq";
  const base = [
    { code: "000660", name: "SK하이닉스", market: "kospi" as const, category: "contract" as const, reportName: "단일판매·공급계약체결(HBM4 장기공급)", receiptNo: "20261109000101", receiptDate: "20261109", filer: "SK하이닉스", remarks: "", changeRate: 4.1 },
    { code: "005930", name: "삼성전자", market: "kospi" as const, category: "shareholder" as const, reportName: "자기주식 취득 및 소각 결정", receiptNo: "20261109000088", receiptDate: "20261109", filer: "삼성전자", remarks: "", changeRate: 2.4 },
    { code: "196170", name: "알테오젠", market: "kosdaq" as const, category: "earnings" as const, reportName: "영업(잠정)실적(공정공시)", receiptNo: "20261108000210", receiptDate: "20261108", filer: "알테오젠", remarks: "", changeRate: 6.4 },
    { code: "051910", name: "LG화학", market: "kospi" as const, category: "capital" as const, reportName: "전환사채권 발행결정", receiptNo: "20261107000155", receiptDate: "20261107", filer: "LG화학", remarks: "", changeRate: -3.2 },
  ];
  const filler = ["contract", "shareholder", "earnings", "capital"] as const;
  const extra = Array.from({ length: 10 }, (_, at) => ({
    code: String(100_000 + at * 11).padStart(6, "0"),
    name: `공시종목${at + 1}`,
    market: (at % 2 === 0 ? "kospi" : "kosdaq") as "kospi" | "kosdaq",
    category: filler[at % filler.length]!,
    reportName: `임시 공시 ${at + 1}`,
    receiptNo: `2026110700${String(300 + at)}`.padEnd(14, "0").slice(0, 14),
    receiptDate: at < 5 ? "20261109" : "20261107",
    filer: `공시종목${at + 1}`,
    remarks: "",
    changeRate: at - 4,
  }));
  const allDisclosures = [...base, ...extra];
  const disclosureItems = scope === "all" ? allDisclosures : allDisclosures.filter((item) => item.market === scope);
  const disclosureCounts = {
    contract: disclosureItems.filter((item) => item.category === "contract").length,
    shareholder: disclosureItems.filter((item) => item.category === "shareholder").length,
    earnings: disclosureItems.filter((item) => item.category === "earnings").length,
    capital: disclosureItems.filter((item) => item.category === "capital").length,
  };

  return {
    scope,
    phase: "regular",
    receivedAt: RECEIVED_AT,
    rrg: part({
      asOf: "2026-11-09",
      themes: [
        {
          code: "301",
          name: "HBM·AI반도체",
          quadrant: "leading",
          changeRate: 3.45,
          memberCount: 24,
          points: [
            { date: "2026-11-03", rsRatio: 99.6, rsMomentum: 100.3 },
            { date: "2026-11-04", rsRatio: 100.2, rsMomentum: 100.8 },
            { date: "2026-11-05", rsRatio: 100.9, rsMomentum: 101.2 },
            { date: "2026-11-06", rsRatio: 101.6, rsMomentum: 101.5 },
            { date: "2026-11-09", rsRatio: 102.4, rsMomentum: 101.9 },
          ],
        },
        {
          code: "302",
          name: "조선·방산",
          quadrant: "weakening",
          changeRate: 0.65,
          memberCount: 16,
          points: [
            { date: "2026-11-03", rsRatio: 101.8, rsMomentum: 100.6 },
            { date: "2026-11-04", rsRatio: 101.6, rsMomentum: 100.2 },
            { date: "2026-11-05", rsRatio: 101.4, rsMomentum: 99.8 },
            { date: "2026-11-06", rsRatio: 101.2, rsMomentum: 99.5 },
            { date: "2026-11-09", rsRatio: 101.1, rsMomentum: 99.2 },
          ],
        },
        {
          code: "303",
          name: "2차전지 소재",
          quadrant: "lagging",
          changeRate: -1.85,
          memberCount: 18,
          points: [
            { date: "2026-11-03", rsRatio: 99.4, rsMomentum: 99.6 },
            { date: "2026-11-04", rsRatio: 99.0, rsMomentum: 99.2 },
            { date: "2026-11-05", rsRatio: 98.6, rsMomentum: 98.9 },
            { date: "2026-11-06", rsRatio: 98.3, rsMomentum: 98.6 },
            { date: "2026-11-09", rsRatio: 98.0, rsMomentum: 98.4 },
          ],
        },
        {
          code: "304",
          name: "바이오 신약",
          quadrant: "improving",
          changeRate: 1.42,
          memberCount: 15,
          points: [
            { date: "2026-11-03", rsRatio: 98.2, rsMomentum: 99.3 },
            { date: "2026-11-04", rsRatio: 98.5, rsMomentum: 99.8 },
            { date: "2026-11-05", rsRatio: 98.9, rsMomentum: 100.4 },
            { date: "2026-11-06", rsRatio: 99.2, rsMomentum: 100.9 },
            { date: "2026-11-09", rsRatio: 99.5, rsMomentum: 101.3 },
          ],
        },
      ],
      sectors: isKosdaq
        ? [
            {
              code: "213",
              name: "반도체",
              quadrant: "leading",
              changeRate: 2.3,
              memberCount: 0,
              points: [
                { date: "2026-11-06", rsRatio: 100.8, rsMomentum: 100.5 },
                { date: "2026-11-09", rsRatio: 101.7, rsMomentum: 101.1 },
              ],
            },
            {
              code: "221",
              name: "제약",
              quadrant: "lagging",
              changeRate: -0.9,
              memberCount: 0,
              points: [
                { date: "2026-11-06", rsRatio: 99.2, rsMomentum: 99.4 },
                { date: "2026-11-09", rsRatio: 98.6, rsMomentum: 98.9 },
              ],
            },
          ]
        : [
            {
              code: "013",
              name: "전기전자",
              quadrant: "leading",
              changeRate: 2.1,
              memberCount: 0,
              points: [
                { date: "2026-11-06", rsRatio: 100.7, rsMomentum: 100.4 },
                { date: "2026-11-09", rsRatio: 101.9, rsMomentum: 101.2 },
              ],
            },
            {
              code: "021",
              name: "금융업",
              quadrant: "lagging",
              changeRate: -0.8,
              memberCount: 0,
              points: [
                { date: "2026-11-06", rsRatio: 99.3, rsMomentum: 99.5 },
                { date: "2026-11-09", rsRatio: 98.7, rsMomentum: 99.0 },
              ],
            },
          ],
    }),
    brokerBook: part({
      totalBidRemaining: isKosdaq ? 1_450_000 : 3_240_000,
      totalAskRemaining: isKosdaq ? 1_830_000 : 2_036_000,
      buyPressurePct: isKosdaq ? 44.2 : 61.4,
      topBuyPressure: isKosdaq
        ? [
            { code: "196170", name: "알테오젠", changeRate: 6.4, bidAskRatio: 215.4, netRemaining: 280_000 },
            { code: "086520", name: "에코프로", changeRate: 3.3, bidAskRatio: 162.1, netRemaining: 145_000 },
          ]
        : [
            { code: "005930", name: "삼성전자", changeRate: 2.4, bidAskRatio: 188.2, netRemaining: 620_000 },
            { code: "000660", name: "SK하이닉스", changeRate: 4.1, bidAskRatio: 174.5, netRemaining: 410_000 },
          ],
      topSellPressure: isKosdaq
        ? [{ code: "058470", name: "리노공업", changeRate: -4.4, bidAskRatio: 52.3, netRemaining: -190_000 }]
        : [{ code: "051910", name: "LG화학", changeRate: -3.2, bidAskRatio: 48.6, netRemaining: -340_000 }],
      foreignLeaders: isKosdaq
        ? [{ code: "196170", name: "알테오젠", changeRate: 6.4, netEok: 840 }]
        : [
            { code: "000660", name: "SK하이닉스", changeRate: 4.1, netEok: 2_150 },
            { code: "028260", name: "삼성물산", changeRate: -0.5, netEok: 620 },
          ],
      programLeaders: isKosdaq
        ? [{ code: "086520", name: "에코프로", changeRate: 3.3, netEok: 410 }]
        : [
            { code: "005930", name: "삼성전자", changeRate: 2.4, netEok: 1_890 },
            { code: "000660", name: "SK하이닉스", changeRate: 4.1, netEok: 1_120 },
          ],
    }),
    disclosures: part({
      totalMatched: disclosureItems.length,
      counts: disclosureCounts,
      items: disclosureItems,
    }),
  };
};

const LEADER_NAMES: Record<Market, readonly string[]> = {
  kospi: ["삼성전자", "SK하이닉스", "현대차", "LG에너지솔루션", "POSCO홀딩스", "기아", "NAVER"],
  kosdaq: ["에코프로비엠", "알테오젠", "HLB", "리노공업", "펄어비스", "셀트리온제약", "엘앤에프"],
};

const leaderRows = (market: Market, sign: 1 | -1, scale: number): MarketNetLeaders["kospi"]["netBuy"] =>
  LEADER_NAMES[market].slice(0, 5).map((name, at) => ({ code: `${market === "kospi" ? "00" : "09"}${sign === 1 ? 1 : 2}${String(at).padStart(3, "0")}`, name, netEok: sign * Math.round((1_200 - at * 170) * scale), changeRate: at === 4 ? null : sign * (3.2 - at * 0.7) }));

const netLeaders = (investor: NetLeaderInvestor, period: NetLeaderPeriod): Wire<MarketNetLeaders> => {
  const days = Number(period);
  const kospiScale = days * (investor === "foreign" ? 1 : 0.6);
  return {
    investor,
    period,
    receivedAt: RECEIVED_AT,
    source: "kiwoom",
    kospi: { netBuy: leaderRows("kospi", 1, kospiScale), netSell: leaderRows("kospi", -1, kospiScale) },
    kosdaq: { netBuy: leaderRows("kosdaq", 1, days * 0.4), netSell: leaderRows("kosdaq", -1, days * 0.4) },
  };
};

const featuredStocks = (count: number, note: (at: number) => Wire<MarketFeaturedList>["stocks"][number]["note"], prefix: string, truncated = false): Wire<MarketFeaturedList> => ({
  total: count + 7,
  truncated,
  stocks: Array.from({ length: count }, (_, at) => ({ code: `${prefix}${String(at).padStart(5, "0")}`.slice(0, 6), name: `${prefix === "7" ? "상한" : prefix === "8" ? "고가" : prefix === "9" ? "급증" : "변동"}종목${at + 1}`, price: 12_000 + at * 1_300, changeRate: at === 4 ? null : 29.9 - at * 4.1, note: note(at) })),
});

const featured = (): Wire<MarketFeatured> => ({
  receivedAt: RECEIVED_AT,
  source: "kiwoom",
  limitUp: part(featuredStocks(6, (at) => ({ kind: "limitStreak", days: at + 1 }), "7")),
  limitDown: part(featuredStocks(2, (at) => ({ kind: "limitStreak", days: at + 1 }), "7")),
  newHigh: part(featuredStocks(6, () => ({ kind: "newExtreme", days: 52 }), "8")),
  newLow: part(featuredStocks(3, () => ({ kind: "newExtreme", days: 52 }), "8")),
  volumeSurge: part(featuredStocks(6, (at) => ({ kind: "volumeSurge", surgeRate: 640 - at * 80 }), "9")),
  vi: part(featuredStocks(6, (at) => ({ kind: "vi", viKind: at % 2 === 0 ? "static" : "dynamic", at: at === 3 ? null : RECEIVED_AT - at * 60, count: at + 1 }), "6")),
});

const mover = (code: string, name: string, changeRate: number, indexPointsPct: number): Wire<MarketIndexMover> => ({ code, name, changeRate, indexPointsPct });

const large = (code: string, name: string, changeRate: number, capJo: number, marketSharePct: number): Wire<MarketLargeStock> => ({ code, name, market: "kospi", price: 70_000, changeRate, marketCapWon: capJo * 1_000_000_000_000, marketSharePct, tradedMillionWon: 500_000 });

const HALF_PERCENT_STEPS = 121;

export const breadthCard = (): Wire<MarketBreadthCard> => ({
  phase: "regular",
  receivedAt: RECEIVED_AT,
  above20Pct: 46.2,
  today: {
    date: "2026-11-09",
    counts: [18, 64, 210, 420, 150, 960, 310, 112, 26],
    halfPercentCounts: Array.from({ length: HALF_PERCENT_STEPS }, (_, step) => Math.round(300 * Math.exp(-(((step - 62) / 8) ** 2)))),
    samples: Array.from({ length: 13 }, (_, at) => ({ minute: 540 + at * 5, counts: [18, 64, 210, 720 - at * 25, 150, 660 + at * 25, 310, 112, 26] })),
    kospi: {
      changeRate: -1.1,
      rising: [mover("105560", "KB금융", 2.1, 0.06), mover("028260", "삼성물산", 1.4, 0.04)],
      falling: [mover("005930", "삼성전자", -2.4, -0.61), mover("000660", "SK하이닉스", -2.9, -0.32), mover("051910", "LG화학", -3.1, -0.05)],
    },
    kosdaq: {
      changeRate: 1.6,
      rising: [mover("247540", "에코프로비엠", 5.2, 0.31), mover("086520", "에코프로", 4.1, 0.22), mover("196170", "알테오젠", 1.9, 0.12)],
      falling: [mover("058470", "리노공업", -1.2, -0.03)],
    },
    largest: [
      large("005930", "삼성전자", -2.4, 420, 24.4),
      large("000660", "SK하이닉스", -2.9, 320, 18.6),
      ...Array.from({ length: 48 }, (_, at) => large(String(400_000 + at * 10), `큰종목${at + 3}`, 1 - at * 0.1, 90 - at, 2)),
    ],
  },
  days: Array.from({ length: 40 }, (_, at) => {
    const median = at < 38 ? Math.sin(at) * 0.8 - 0.1 : 0.4;
    return { date: new Date(Date.UTC(2026, 10, 9 - (39 - at))).toISOString().slice(0, 10), p10: median - 3, p25: median - 1.2, median, p75: median + 1.3, p90: median + 3.4, risingPct: 50 + median * 12, kospiRate: at === 0 ? null : at === 39 ? -1.1 : Math.cos(at) * 0.9, kosdaqRate: at === 0 ? null : Math.sin(at + 1) };
  }),
});

const FEAR_GREED_DAYS = 366;

export const fearGreedCard = (): Wire<MarketFearGreedCard> => ({
  days: Array.from({ length: FEAR_GREED_DAYS }, (_, at) => {
    const back = FEAR_GREED_DAYS - 1 - at;
    const score = back === 0 ? 54 : back < 20 ? 48 : back < 60 ? 23 : 80;
    const reading = (value: number) => ({ score, value });
    return {
      date: new Date(Date.UTC(2026, 10, 9 - back)).toISOString().slice(0, 10),
      score,
      kospi: 2_600 + Math.sin(at / 30) * 200,
      readings: {
        trendPct: { score: back === 0 ? 20 : score, value: -16 },
        newExtremes: { score, highs: 17.2, lows: 25.8 },
        risingMoneyPct: reading(57.1),
        volatilityPct: { score: back === 0 ? 80 : score, value: 38.4 },
        leverageTimes: reading(2.5),
        overTreasuryPct: reading(-3.4),
        creditGrowthPct: reading(7.2),
      },
    };
  }),
});

const BUILDERS: Record<string, (market: Market, period: MarketOverviewPeriod) => unknown> = { index, sectors, flow, "flow/intraday": intraday, turnover, credit, streaks };

const parseScope = (raw: string | null): MarketOverviewScope | null => {
  if (raw === null || raw === "all") return "all";
  if (raw === "kospi" || raw === "kosdaq") return raw;
  return null;
};

const PERIODS: readonly MarketOverviewPeriod[] = ["5", "10", "20", "60", "120", "1y", "3y", "5y"];

const parsePeriod = (raw: string | null): MarketOverviewPeriod => PERIODS.find((period) => period === raw) ?? "20";

export function marketOverviewBaseline(url: URL, method: string): FixtureReply | null {
  const route = /^\/api\/market-overview\/(.+)$/.exec(url.pathname)?.[1];
  if (route === undefined || method !== "GET") return null;
  if (route === "global-indices") return { body: { updatedAt: null, items: [] } };
  if (route === "us-index-futures") return { body: { updatedAt: null, items: [] } };
  if (route === "calendar") return { body: { updatedAt: null, events: [] } };
  if (route === "themes") return { body: themes() };
  if (route === "featured") return { body: featured() };
  if (route === "breadth") return { body: breadthCard() };
  if (route === "fear-greed") return { body: fearGreedCard() };
  if (route === "net-leaders") {
    const investor = url.searchParams.get("investor") ?? "foreign";
    const period = url.searchParams.get("period") ?? "1";
    return { body: netLeaders(investor as NetLeaderInvestor, period as NetLeaderPeriod) };
  }
  if (route === "derived") {
    const scope = parseScope(url.searchParams.get("scope"));
    return scope === null ? null : { body: derived(scope) };
  }
  if (route === "pro") {
    const scope = parseScope(url.searchParams.get("scope"));
    return scope === null ? null : { body: pro(scope) };
  }
  const build = BUILDERS[route];
  const market = url.searchParams.get("market");
  if (build === undefined || (market !== "kospi" && market !== "kosdaq")) return null;
  return { body: build(market, parsePeriod(url.searchParams.get("period"))) };
}

export const marketOverviewCalls = (scenario: Scenario, route: string, market: Market): number =>
  scenario.requests.filter((request) => {
    const url = new URL(request.url());
    return url.pathname === `/api/market-overview/${route}` && url.searchParams.get("market") === market;
  }).length;

export const marketOverviewScopedCalls = (scenario: Scenario, route: string, scope: MarketOverviewScope): number =>
  scenario.requests.filter((request) => {
    const url = new URL(request.url());
    return url.pathname === `/api/market-overview/${route}` && (url.searchParams.get("scope") ?? "all") === scope;
  }).length;

export const anyMarketOverviewCall = (scenario: Scenario): boolean =>
  scenario.requests.some((request) => {
    const pathname = new URL(request.url()).pathname;
    return pathname.startsWith("/api/market-overview/") && pathname !== "/api/market-overview/global-indices" && pathname !== "/api/market-overview/us-index-futures";
  });

const row = (rank: number, code: string, name: string, changeRate: number, figures: RankingRow["figures"]): RankingRow => ({ rank, code, name, listed: true, price: 70_000 + rank, changeRate, figures });

export const RANKING_ROWS: Record<Market, Record<"tradeAmount" | "gainers" | "losers", RankingRow[]>> = {
  kospi: {
    tradeAmount: [row(1, "005930", "삼성전자", 1.5, { kind: "tradeAmount", tradeAmount: 900_000_000_000, volume: 1_000_000, placesGained: 0 }), row(2, "028260", "삼성물산", -0.5, { kind: "tradeAmount", tradeAmount: 500_000_000_000, volume: 800_000, placesGained: 1 })],
    gainers: [row(1, "000660", "SK하이닉스", 8.2, { kind: "movers", priceChange: 9_000, volume: 700_000 })],
    losers: [row(1, "051910", "LG화학", -6.1, { kind: "movers", priceChange: -20_000, volume: 300_000 })],
  },
  kosdaq: {
    tradeAmount: [row(1, "086520", "에코프로", 3.3, { kind: "tradeAmount", tradeAmount: 300_000_000_000, volume: 500_000, placesGained: 0 })],
    gainers: [row(1, "196170", "알테오젠", 12.0, { kind: "movers", priceChange: 30_000, volume: 200_000 })],
    losers: [row(1, "058470", "리노공업", -4.4, { kind: "movers", priceChange: -9_000, volume: 100_000 })],
  },
};

export function serveMarketRankings(scenario: Scenario): void {
  scenario.on(
    (url, request) => url.pathname === "/api/rankings" && request.method() === "POST",
    (request) => {
      const asked: RankingRequest = request.postDataJSON();
      const ranking = asked.ranking;
      const requestedMarket = "market" in ranking ? ranking.market : "kospi";
      const rows =
        ranking.kind === "tradeAmount" || ranking.kind === "gainers" || ranking.kind === "losers"
          ? requestedMarket === "all"
            ? [...RANKING_ROWS.kospi[ranking.kind], ...RANKING_ROWS.kosdaq[ranking.kind]].map((item, idx) => ({ ...item, rank: idx + 1 }))
            : RANKING_ROWS[requestedMarket === "kosdaq" ? "kosdaq" : "kospi"][ranking.kind]
          : [];
      return { body: { rows, pages: 1, end: true, limited: false, hidden: 0, fetchedAt: Math.floor(scenario.now / 1000), source: "kiwoom" } satisfies RankingPage };
    },
  );
}
