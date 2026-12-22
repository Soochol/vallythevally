import { describe, expect, test } from "vitest";
import type { Connection } from "../../api/connection";
import type { MarketOverviewFlowCard } from "../../api/generated/MarketOverviewFlowCard";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { MoveReasonListEntry } from "../../api/generated/MoveReasonListEntry";
import type { RankingRow } from "../../api/generated/RankingRow";
import type { SeriesRuntime } from "../index-intraday/intradayData";
import {
  buildHeroParticles,
  buildHomeEtfRows,
  buildHomeFlowSentence,
  buildHomeInvestorRows,
  buildHomeMoveReasonRows,
  buildHomeThemeCards,
  buildIndexSummaryRows,
  buildIntradayChartGeometry,
  countUpValue,
  formatHomeRankingMetric,
  formatKstBriefDate,
  HOME_COMMUNITY_TABS,
  HOME_MOVE_REASON_LIMIT,
  heroVariantOf,
  HOME_MARKET_TABS,
  type HomeInvestorRow,
  pointOnPolyline,
  resolveHomeMarketMeta,
  activeHomeSection,
  homeNavItems,
} from "./homeModel";

const kospiCard: MarketOverviewIndexCard = {
  context: { market: "kospi", phase: "regular", receivedAt: 1_794_186_000, source: "kiwoom" },
  index: {
    status: "ok",
    value: {
      code: "001",
      name: "코스피",
      level: 2650.12,
      changeRate: 0.85,
      breadth: { rising: 520, flat: 60, falling: 310, upperLimit: 3, lowerLimit: 1 },
      tradeValueEok: 85_000,
      volatility: { level: 18.4, changeRate: -1.2 },
    },
  },
  investors: {
    status: "ok",
    value: { individualEok: -15_600n, foreignEok: 12_480n, institutionEok: 3_120n },
  },
};

const kosdaqCard: MarketOverviewIndexCard = {
  context: { market: "kosdaq", phase: "regular", receivedAt: 1_794_186_000, source: "kiwoom" },
  index: {
    status: "ok",
    value: {
      code: "101",
      name: "코스닥",
      level: 850.5,
      changeRate: -0.3,
      breadth: { rising: 400, flat: 40, falling: 500, upperLimit: 2, lowerLimit: 1 },
      tradeValueEok: 60_000,
      volatility: null,
    },
  },
  investors: {
    status: "ok",
    value: { individualEok: 640n, foreignEok: -640n, institutionEok: 0n },
  },
};

const flowCard: MarketOverviewFlowCard = {
  context: { market: "kospi", phase: "regular", receivedAt: 1_794_186_000, source: "kiwoom" },
  period: "5",
  investors: {
    status: "ok",
    value: [{ date: "2026-11-09", individualEok: -400n, foreignEok: 100n, institutionEok: 300n }],
  },
  program: {
    status: "ok",
    value: [{ date: "2026-11-09", arbitrageEok: -20, nonArbitrageEok: 150, totalEok: 130 }],
  },
};

const kospiRuntime: SeriesRuntime = {
  id: "kospi",
  loading: false,
  error: null,
  data: {
    day: 20_766,
    dayLabel: "11-09",
    base: 2627.78,
    points: [
      { minute: 540, close: 2630, change: 2.22, pct: 0.08 },
      { minute: 570, close: 2645, change: 17.22, pct: 0.66 },
      { minute: 600, close: 2650.12, change: 22.34, pct: 0.85 },
    ],
    lastPrice: 2650.12,
    lastChange: 22.34,
    lastPct: 0.85,
    latestMinute: 600,
  },
};

describe("homeModel", () => {
  test("탭 정의가 요구한 순서와 경로를 따른다", () => {
    expect(HOME_MARKET_TABS.map((tab) => [tab.id, tab.symbol])).toEqual([
      ["kospi", "IDX:001"],
      ["kosdaq", "IDX:101"],
    ]);
    expect(HOME_COMMUNITY_TABS.map((tab) => [tab.label, tab.boardPath])).toEqual([
      ["인기", "/board"],
      ["공지", "/board?cat=notice"],
    ]);
  });

  test("buildIndexSummaryRows는 코스피·코스닥·VKOSPI·거래대금 4줄을 만든다", () => {
    const rows = buildIndexSummaryRows({
      kospiCard,
      kosdaqCard,
      intradaySeries: { kospi: kospiRuntime },
    });
    expect(rows.map((row) => row.id)).toEqual(["kospi", "kosdaq", "vkospi", "tradeValue"]);
    expect(rows[0]).toMatchObject({
      kind: "index",
      symbol: "IDX:001",
      level: 2650.12,
      changeRate: 0.85,
      direction: "up",
      prevClose: 2627.78,
      spark: [2630, 2645, 2650.12],
    });
    expect(rows[1]).toMatchObject({
      kind: "index",
      symbol: "IDX:101",
      level: 850.5,
      changeRate: -0.3,
      direction: "down",
    });
    expect(rows[2]).toMatchObject({
      kind: "stat",
      valueText: "18.40",
      secondaryText: "−1.20%",
      direction: "down",
      hasData: true,
    });
    expect(rows[3]).toMatchObject({
      kind: "stat",
      valueText: "8.5조",
      secondaryText: "코스닥 6.0조",
      direction: "flat",
      hasData: true,
    });
  });

  test("buildIntradayChartGeometry는 빈 배열·1점·평탄선·정상 시계열을 처리한다", () => {
    expect(buildIntradayChartGeometry([], 2600, 560, 160).empty).toBe(true);

    const single = buildIntradayChartGeometry([{ close: 2650 }], 2650, 560, 160);
    expect(single.empty).toBe(false);
    expect(single.baselineY).toBe(80);
    expect(single.linePath).toBe("M4.0 80.0 L556.0 80.0");

    const flat = buildIntradayChartGeometry([{ close: 2650 }, { close: 2650 }], 2650, 560, 160);
    expect(flat.baselineY).toBe(80);
    expect(flat.endY).toBe(80);

    const normal = buildIntradayChartGeometry(
      [{ close: 2600 }, { close: 2625 }, { close: 2650 }],
      2620,
      560,
      160,
    );
    expect(normal.empty).toBe(false);
    expect(normal.min).toBe(2600);
    expect(normal.max).toBe(2650);
    expect(normal.endX).toBe(556);
    expect(normal.endY).toBe(10);
    expect(normal.baselineY).toBeCloseTo(94, 0);
    expect(normal.areaPath.endsWith("Z")).toBe(true);
  });

  test("buildIntradayChartGeometry는 더 큰 높이에 맞춰 선·영역·기준선·끝점 Y를 비례 확대한다", () => {
    const points = [{ close: 2600 }, { close: 2650 }, { close: 2625 }];
    const baseHeight = buildIntradayChartGeometry(points, 2620, 560, 160);
    const taller = buildIntradayChartGeometry(points, 2620, 560, 280);

    expect(baseHeight.linePath).toBe("M4.0 150.0 L280.0 10.0 L556.0 80.0");
    expect(baseHeight.areaPath).toBe("M4.0 150.0 L280.0 10.0 L556.0 80.0 L556.0 150.0 L4.0 150.0 Z");
    expect(baseHeight.baselineY).toBe(94);
    expect(baseHeight.endY).toBe(80);

    expect(taller.empty).toBe(false);
    expect(taller.linePath).toBe("M4.0 270.0 L280.0 10.0 L556.0 140.0");
    expect(taller.areaPath).toBe("M4.0 270.0 L280.0 10.0 L556.0 140.0 L556.0 270.0 L4.0 270.0 Z");
    expect(taller.baselineY).toBe(166);
    expect(taller.endY).toBe(140);
  });

  test("buildHomeInvestorRows는 실시간 순매수와 프로그램 합계를 합쳐 최대 절댓값을 구한다", () => {
    const summary = buildHomeInvestorRows(kospiCard, flowCard);
    expect(summary.rows.map((row) => [row.subject, row.label, row.valueEok, row.direction])).toEqual([
      ["foreign", "외국인", 12_480, "up"],
      ["institution", "기관", 3_120, "up"],
      ["individual", "개인", -15_600, "down"],
      ["program", "프로그램", 130, "up"],
    ]);
    expect(summary.maxAbs).toBe(15_600);

    const emptySummary = buildHomeInvestorRows(undefined, undefined);
    expect(emptySummary.maxAbs).toBe(0);
    expect(emptySummary.rows.every((row) => row.valueEok === null && row.direction === "flat")).toBe(true);
  });

  test("formatHomeRankingMetric은 거래대금과 등락 탭 지표를 알맞게 만든다", () => {
    const tradeRow: RankingRow = {
      rank: 1,
      code: "005930",
      name: "삼성전자",
      listed: true,
      price: 70_000,
      changeRate: 1.5,
      figures: { kind: "tradeAmount", tradeAmount: 900_000_000_000, volume: 1_000_000, placesGained: 0 },
    };
    expect(formatHomeRankingMetric("tradeAmount", tradeRow)).toEqual({
      primary: "9,000억",
      secondary: "70,000",
      rate: { text: "+1.50%", tone: "up" },
    });

    const gainerRow: RankingRow = {
      rank: 1,
      code: "000660",
      name: "SK하이닉스",
      listed: true,
      price: 210_000,
      changeRate: 8.2,
      figures: { kind: "movers", priceChange: 15_900, volume: 700_000 },
    };
    expect(formatHomeRankingMetric("gainers", gainerRow)).toEqual({
      primary: "210,000",
      secondary: "+15,900",
      rate: { text: "+8.20%", tone: "up" },
    });
  });

  test("formatKstBriefDate와 resolveHomeMarketMeta는 KST 날짜와 장 상태를 계산한다", () => {
    const nowMs = Date.parse("2026-11-09T10:00:00+09:00");
    expect(formatKstBriefDate(nowMs)).toBe("11월 9일 (월)");

    const liveConn: Connection = {
      socket: "open",
      status: { realtime: "live", since: 1_794_186_000, backfilling: false },
    };
    const meta = resolveHomeMarketMeta({
      nowMs,
      selectedCard: kospiCard,
      fallbackCard: kospiCard,
      connection: liveConn,
      link: null,
    });
    expect(meta.dateLabel).toBe("11월 9일 (월)");
    expect(meta.sessionBadge).toEqual({ kind: "live", label: "정규장" });
    expect(meta.receivedAt).toBe(1_794_186_000);
  });
});

describe("홈 히어로 모델", () => {
  const investor = (subject: HomeInvestorRow["subject"], valueEok: number | null): HomeInvestorRow => ({
    subject,
    label: subject === "foreign" ? "외국인" : subject === "individual" ? "개인" : subject === "institution" ? "기관" : "프로그램",
    valueEok,
    direction: valueEok === null || valueEok === 0 ? "flat" : valueEok > 0 ? "up" : "down",
  });

  test("흐름 문장은 외국인과 개인의 순매수를 팔고·샀습니다로 잇는다", () => {
    const clauses = buildHomeFlowSentence([
      investor("foreign", -3200),
      investor("institution", 900),
      investor("individual", 2300.4),
    ]);
    expect(clauses.map((clause) => `${clause.subjectText} ${clause.amountText} ${clause.verbText}`).join(" ")).toBe(
      "외국인이 3,200억 팔고, 개인이 2,300억 샀습니다",
    );
    expect(clauses.map((clause) => clause.direction)).toEqual(["down", "up"]);
  });

  test("흐름 문장은 1조 이상을 조 단위로 쓰고 값이 없거나 0인 주체를 뺀다", () => {
    expect(
      buildHomeFlowSentence([investor("foreign", 12_000), investor("individual", 0)]).map((clause) => [
        clause.amountText,
        clause.verbText,
      ]),
    ).toEqual([["1.2조", "샀습니다"]]);
    expect(buildHomeFlowSentence([investor("foreign", null), investor("individual", 0.2)])).toEqual([]);
  });

  test("로그아웃이면 전체 히어로, 로그인이면 띠 히어로를 쓴다", () => {
    expect(heroVariantOf(true)).toBe("full");
    expect(heroVariantOf(false)).toBe("band");
  });

  test("숫자 세기는 시작값에서 출발해 시간이 다 되면 목표값에 멈춘다", () => {
    expect(countUpValue(0, 2650.12, 0, 1400)).toBe(0);
    const middle = countUpValue(0, 2650.12, 700, 1400);
    expect(middle).toBeGreaterThan(2650.12 / 2);
    expect(middle).toBeLessThan(2650.12);
    expect(countUpValue(0, 2650.12, 1400, 1400)).toBe(2650.12);
    expect(countUpValue(100, 50, 5000, 1400)).toBe(50);
    expect(countUpValue(100, 50, 0, 0)).toBe(50);
  });

  test("꺾은선 위 비율 위치는 양 끝과 구간 사이를 선형으로 잇는다", () => {
    const points = [
      { x: 0, y: 10 },
      { x: 10, y: 20 },
      { x: 20, y: 0 },
    ];
    expect(pointOnPolyline(points, 0)).toEqual({ x: 0, y: 10 });
    expect(pointOnPolyline(points, 0.25)).toEqual({ x: 5, y: 15 });
    expect(pointOnPolyline(points, 1)).toEqual({ x: 20, y: 0 });
    expect(pointOnPolyline(points, 2)).toEqual({ x: 20, y: 0 });
    expect(pointOnPolyline([], 0.5)).toEqual({ x: 0, y: 0 });
  });

  test("입자는 같은 씨앗이면 같은 배치를 내고 목표가 선 위에 있다", () => {
    const points = [
      { x: 0, y: 100 },
      { x: 300, y: 40 },
    ];
    const first = buildHeroParticles(points, 50, 300, 200, 7);
    const again = buildHeroParticles(points, 50, 300, 200, 7);
    expect(first).toEqual(again);
    expect(first).toHaveLength(50);
    expect(first[0]).toMatchObject({ targetX: 0 });
    expect(first[49]).toMatchObject({ targetX: 300 });
    for (const particle of first) {
      const lineY = 100 - (particle.targetX / 300) * 60;
      expect(Math.abs(particle.targetY - lineY)).toBeLessThanOrEqual(2);
      expect(particle.startX).toBeGreaterThanOrEqual(0);
      expect(particle.startX).toBeLessThan(300);
      expect(particle.delay).toBeLessThan(0.35);
    }
    expect(buildHeroParticles([], 50, 300, 200, 7)).toEqual([]);
  });
});

describe("홈 2차 구획 모델", () => {
  const theme = (id: string, weightedRate: number | null, leader = "005930") => ({
    id,
    name: id,
    summary: weightedRate === undefined ? null : { weightedRate, tradedMillionWon: 1, rising: 3, flat: 1, falling: 2, leader },
    members: [{ symbol: "005930", name: "삼성전자", price: 1, changeRate: 1 }],
    missing: [],
  });

  test("테마 카드는 가중 등락률 내림차순 상위 6개이고 등락률이 없는 테마를 뺀다", () => {
    const themes = [theme("a", 1), theme("b", 3.5), theme("c", null), theme("d", -2), theme("e", 0.5), theme("f", 2), theme("g", 4), theme("h", -0.1)];
    const cards = buildHomeThemeCards(themes);
    expect(cards.map((card) => card.id)).toEqual(["g", "b", "f", "a", "e", "h"]);
    expect(cards[0]).toMatchObject({ direction: "up", rising: 3, falling: 2, leaderName: "삼성전자" });
    expect(cards[5]!.direction).toBe("down");
    expect(buildHomeThemeCards([{ ...theme("x", 1), summary: null }])).toEqual([]);
    expect(buildHomeThemeCards([theme("y", 1, "999999")])[0]!.leaderName).toBeNull();
  });

  test("ETF 줄은 5일 순유입이 양수인 것만 많은 순으로 5개 고른다", () => {
    const row = (code: string, netFlowWon: number, netFlow5dWon: number | null) => ({
      code,
      name: code,
      issuer: null,
      inCatalog: true,
      style: null,
      listedShares: 0,
      shareChange: 0,
      shareChangePct: null,
      netFlowWon,
      netFlow1dWon: null,
      netFlow5dWon,
      netFlow20dWon: null,
      flowToAumPct: null,
      aumWon: 0,
      marketCapWon: 0,
      nav: 0,
      closePrice: 0,
      premiumBps: null,
      streakDays: 2,
      sparklineFlow: [],
    });
    const rows = buildHomeEtfRows([
      row("a", 1, 10),
      row("b", 50, null),
      row("c", 5, -3),
      row("d", 9, 40),
      row("e", 1, 30),
      row("f", 1, 20),
      row("g", 1, 5),
    ]);
    expect(rows.map((entry) => [entry.code, entry.flowWon])).toEqual([
      ["b", 50],
      ["d", 40],
      ["e", 30],
      ["f", 20],
      ["a", 10],
    ]);
  });

  test("순매수 순위 지표는 순매수 금액을 억 단위 부호와 함께 보인다", () => {
    const row: RankingRow = {
      rank: 1,
      code: "005930",
      name: "삼성전자",
      listed: true,
      price: 70_000,
      changeRate: 1.5,
      figures: { kind: "netAmounts", net: 120_000_000_000, buy: 300_000_000_000, sell: 180_000_000_000 },
    };
    const metric = formatHomeRankingMetric("foreignNetBuy", row);
    expect(metric.primary).toBe("+1,200억");
    expect(metric.secondary).toBe("70,000");
    expect(metric.rate.tone).toBe("up");
  });
});

describe("홈 구획 바로가기", () => {
  test("로그아웃이면 작업 영역 바로가기를 끝에 더한다", () => {
    expect(homeNavItems(false).map((item) => item.id)).toEqual([
      "indices",
      "flow",
      "ranking",
      "move-reasons",
      "themes",
      "investors",
      "etf",
      "community",
    ]);
    expect(homeNavItems(false)[3]).toEqual({ id: "move-reasons", label: "등락 이유" });
    expect(homeNavItems(true).at(-1)).toEqual({ id: "workspace", label: "작업 영역" });
  });

  test("기준선 위로 올라간 마지막 구획을 고르고, 아무 구획도 닿지 않으면 고르지 않는다", () => {
    const tops = [
      { id: "indices", top: -400 },
      { id: "flow", top: 40 },
      { id: "ranking", top: 500 },
    ] as const;
    expect(activeHomeSection(tops, 80, false)).toBe("flow");
    expect(activeHomeSection(tops, 20, false)).toBe("indices");
    expect(activeHomeSection(tops.map((t) => ({ ...t, top: t.top + 1000 })), 80, false)).toBeNull();
  });

  test("끝까지 내리면 마지막 구획을 고른다", () => {
    const tops = [
      { id: "etf", top: -200 },
      { id: "community", top: 300 },
    ] as const;
    expect(activeHomeSection(tops, 80, true)).toBe("community");
    expect(activeHomeSection([{ id: "etf", top: 300 }], 80, true)).toBeNull();
  });
});

describe("홈 등락 이유 모델", () => {
  const AT_09_41 = Date.UTC(2026, 10, 9, 0, 41) / 1000;
  const AT_09_45 = Date.UTC(2026, 10, 9, 0, 45) / 1000;

  const entry = (
    symbol: string,
    name: string,
    direction: "up" | "down",
    changePct: number,
    since: number,
    primary: MoveReasonListEntry["primary"],
  ): MoveReasonListEntry => ({
    symbol,
    name,
    direction,
    changePct,
    changePctAt: since,
    since,
    primary,
  });

  test("buildHomeMoveReasonRows는 등락률 절댓값 내림차순·시각 오름차순·코드 오름차순으로 상위 5개를 만든다", () => {
    const news = (reason: string, press = "이데일리"): MoveReasonListEntry["primary"] => ({
      kind: "news",
      reason,
      press,
      articleTime: "09:40:00",
    });
    const theme = (themeName: string): MoveReasonListEntry["primary"] => ({
      kind: "theme",
      source: "kiwoom",
      themeName,
      sameDirectionCount: 8,
    });

    const rows = buildHomeMoveReasonRows([
      entry("000660", "SK하이닉스", "up", 6.2, AT_09_45, news("HBM 수주 확대")),
      entry("005930", "삼성전자", "up", 6.2, AT_09_41, news("실적 서프라이즈", "   ")),
      entry("005380", "현대차", "up", 6.2, AT_09_41, theme("로봇")),
      entry("035420", "NAVER", "up", 9.8, AT_09_45, news("AI 플랫폼 제휴", "한국경제")),
      entry("035720", "카카오", "up", 3.1, AT_09_41, news("자회사 상장 기대")),
      entry("051910", "LG화학", "up", 1.5, AT_09_41, theme("2차전지")),
    ]);

    expect(HOME_MOVE_REASON_LIMIT).toBe(5);
    expect(rows.map((row) => row.symbol)).toEqual(["035420", "005380", "005930", "000660", "035720"]);
    expect(rows[0]).toEqual({
      symbol: "035420",
      name: "NAVER",
      direction: "up",
      rateText: "+9.80%",
      primary: { kind: "news", text: "AI 플랫폼 제휴", press: "한국경제" },
      since: "09:45부터",
    });
    expect(rows[1]!.primary).toEqual({ kind: "theme", text: "로봇 동반 상승" });
    expect(rows[2]!.primary).toEqual({ kind: "news", text: "실적 서프라이즈", press: null });

    const falling = buildHomeMoveReasonRows(
      [
        entry("051910", "LG화학", "down", -4.2, AT_09_41, theme("로봇")),
        entry("068270", "셀트리온", "down", -7.5, AT_09_45, news("가이던스 하향", "연합인포맥스")),
      ],
      1,
    );
    expect(falling).toEqual([
      {
        symbol: "068270",
        name: "셀트리온",
        direction: "down",
        rateText: "−7.50%",
        primary: { kind: "news", text: "가이던스 하향", press: "연합인포맥스" },
        since: "09:45부터",
      },
    ]);
  });
});
