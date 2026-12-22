import { describe, expect, test } from "vitest";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import type { MarketOverviewIndexCard } from "../../api/generated/MarketOverviewIndexCard";
import type { MarketOverviewSector } from "../../api/generated/MarketOverviewSector";
import type { MoveReasonListEntry } from "../../api/generated/MoveReasonListEntry";
import type { RankingRow } from "../../api/generated/RankingRow";
import {
  activeHomeSection,
  buildBreadthTitle,
  buildHomeEtfRows,
  buildHomeMoveReasonRows,
  buildHomeStats,
  buildHomeThemeRows,
  buildIndexFigure,
  buildIndexLine,
  buildRankingTitle,
  buildSectorTitle,
  buildThemeTitle,
  formatFlowBasis,
  heroVariantOf,
  HOME_COMMUNITY_TABS,
  HOME_MOVE_REASON_LIMIT,
  homeNavItems,
  layoutThemeStrip,
  sectorTileFill,
  sectorTileText,
} from "./homeModel";
import type { HomeStock } from "./homeStocks";

const indexCard = (rising: number, falling: number): MarketOverviewIndexCard => ({
  context: { market: "kospi", phase: "regular", receivedAt: 1_794_186_000, source: "kiwoom" },
  index: {
    status: "ok",
    value: {
      code: "001",
      name: "코스피",
      level: 2650.12,
      changeRate: 0.85,
      breadth: { rising, flat: 60, falling, upperLimit: 3, lowerLimit: 1 },
      tradeValueEok: 85_000,
      volatility: { level: 18.4, changeRate: -1.2 },
    },
  },
  investors: { status: "ok", value: { individualEok: 0n, foreignEok: 0n, institutionEok: 0n } },
});

const sector = (name: string, tradeValueEok: number, partOf: string | null = null): MarketOverviewSector =>
  ({ code: name, name, changeRate: 1, tradeValueEok, partOf }) as unknown as MarketOverviewSector;

const stock = (code: string, rate: number, eok: number, name = code): HomeStock => ({
  code,
  name,
  price: 1_000,
  rate,
  amountWon: eok * 100_000_000,
  approximate: false,
});

const theme = (id: string, weightedRate: number | null, symbols: readonly string[] = []): HeatmapBoardTheme =>
  ({ id, name: id, summary: weightedRate === null ? null : { weightedRate }, members: symbols.map((symbol) => ({ symbol })) }) as unknown as HeatmapBoardTheme;

describe("홈 히어로 문장과 지수", () => {
  test("두 시장을 더해 많은 쪽을 먼저 쓴다", () => {
    const text = (clauses: ReturnType<typeof buildBreadthTitle>) => clauses?.map((clause) => clause.countText + clause.verbText).join(" ");
    expect(text(buildBreadthTitle(indexCard(600, 900), indexCard(464, 546)))).toBe("1,446종목이 내리고 1,064종목이 올랐습니다");
    expect(text(buildBreadthTitle(indexCard(900, 100), indexCard(100, 100)))).toBe("1,000종목이 오르고 200종목이 내렸습니다");
  });

  test("한 시장이라도 자료가 없으면 문장을 만들지 않는다", () => {
    expect(buildBreadthTitle(indexCard(1, 1), undefined)).toBeNull();
  });

  test("지수 카드가 없으면 값을 비우고 있으면 전일 종가를 되짚는다", () => {
    expect(buildIndexFigure("kospi", undefined, undefined)).toMatchObject({ level: null, changeRate: null, direction: "flat", closes: [] });
    const figure = buildIndexFigure("kospi", indexCard(1, 1), undefined);
    expect(figure).toMatchObject({ level: 2650.12, direction: "up" });
    expect(figure.prevClose).toBeCloseTo(2650.12 / 1.0085, 1);
  });

  test("장중 선은 두 점부터 그리고 전일 종가 높이를 함께 준다", () => {
    expect(buildIndexLine([10], 10, 100, 50)).toBeNull();
    const line = buildIndexLine([10, 20], 10, 100, 50);
    expect(line?.path).toBe("M0.0 48.0L100.0 2.0");
    expect(line?.baselineY).toBe(48);
  });

  test("로그아웃이면 전체 히어로, 로그인이면 띠 히어로를 쓴다", () => {
    expect([heroVariantOf(true), heroVariantOf(false)]).toEqual(["full", "band"]);
  });

  test("지표 줄은 거래대금 둘과 VKOSPI이고 자료가 없으면 줄표를 쓴다", () => {
    expect(buildHomeStats(indexCard(1, 1), undefined).map(({ id, valueText, rateText }) => [id, valueText, rateText])).toEqual([
      ["kospiTradeValue", "8.5조", null],
      ["kosdaqTradeValue", "—", null],
      ["vkospi", "18.40", "−1.20%"],
    ]);
  });
});

describe("홈 업종 지도", () => {
  test("한 업종이 30퍼센트를 넘으면 비중을, 아니면 1위 업종을 쓴다", () => {
    expect(buildSectorTitle([sector("전기·전자", 45), sector("금융", 20)], 100)).toBe("코스피 거래대금의 45%가 전기·전자에 몰렸습니다");
    expect(buildSectorTitle([sector("전기·전자", 20), sector("금융", 15)], 100)).toBe("코스피에서 전기·전자의 거래대금이 가장 많습니다");
    expect(buildSectorTitle([], 100)).toBeNull();
  });

  test("하위 업종은 세지 않고 시장 거래대금이 1위보다 작으면 업종 합계로 나눈다", () => {
    expect(buildSectorTitle([sector("제조", 60), sector("부품", 90, "제조"), sector("금융", 40)], 10)).toBe("코스피 거래대금의 60%가 제조에 몰렸습니다");
  });

  test("타일 색은 등락률이 클수록 짙고 보합은 바탕색이다", () => {
    expect(sectorTileFill(0)).toBe("var(--home-tile-base)");
    expect(sectorTileFill(5)).toBe("color-mix(in srgb, var(--tile-up) 100%, var(--home-tile-base))");
    expect(sectorTileFill(-1.5)).toContain("var(--tile-down) 73%");
  });

  test("타일이 작아지면 글줄을 줄인다", () => {
    expect([sectorTileText(600, 400, "전기·전자"), sectorTileText(150, 100, "금융"), sectorTileText(90, 38, "금융"), sectorTileText(40, 40, "금융")].map(({ lines }) => lines)).toEqual([3, 2, 1, 0]);
  });
});

describe("홈 순위와 테마", () => {
  const ranked = (name: string, tradeAmount: number): RankingRow => ({ name, figures: { kind: "tradeAmount", tradeAmount } }) as unknown as RankingRow;

  test("순위 제목은 받침에 맞는 조사로 두 종목을 잇는다", () => {
    expect(buildRankingTitle([ranked("삼성전자", 3e12), ranked("SK하이닉스", 2e12), ranked("기타", 9e12)])).toBe("삼성전자와 SK하이닉스에서 5.0조원이 오갔습니다");
    expect(buildRankingTitle([ranked("현대건설", 1e12), ranked("기아", 1e12)])).toMatch(/^현대건설과 기아에서/);
    expect(buildRankingTitle([])).toBeNull();
  });

  test("고른 방향의 테마만 많이 움직인 순으로 놓고 종목은 거래대금 순이다", () => {
    const themes = [theme("가", 1, ["A", "B", "없음"]), theme("나", 4), theme("다", -3), theme("라", null), theme("마", 0)];
    const stocks = new Map([stock("A", 1, 10), stock("B", 2, 90)].map((entry) => [entry.code, entry]));
    const rising = buildHomeThemeRows(themes, stocks, "up");
    expect(rising.map((row) => row.id)).toEqual(["나", "가"]);
    expect(rising[1]!.stocks.map((entry) => entry.code)).toEqual(["B", "A"]);
    expect(buildThemeTitle(rising, "up")).toBe("나 테마가 4.0%로 가장 많이 올랐습니다");
    expect(buildThemeTitle(buildHomeThemeRows(themes, stocks, "down"), "down")).toBe("다 테마가 3.0%로 가장 많이 내렸습니다");
    expect(buildThemeTitle([], "up")).toBeNull();
  });

  test("대표 종목 이름은 다른 점이 없는 쪽에 놓고 자리가 좁으면 뺀다", () => {
    const lead = stock("L", 5, 900, "대표종목");
    expect(layoutThemeStrip([lead], 900).label?.anchor).toBe("start");
    expect(layoutThemeStrip([lead, stock("R", 7, 10)], 900).label?.anchor).toBe("end");
    expect(layoutThemeStrip([lead], 300).label).toBeNull();
    expect(layoutThemeStrip([], 900)).toEqual({ dots: [], label: null });
  });
});

describe("홈 ETF와 바로가기", () => {
  test("순유입이 양수인 ETF만 많은 순으로 고른다", () => {
    const rows = [
      { code: "1", name: "가", netFlow5dWon: 10, netFlowWon: 0 },
      { code: "2", name: "나", netFlow5dWon: null, netFlowWon: 30 },
      { code: "3", name: "다", netFlow5dWon: -5, netFlowWon: 50 },
    ];
    expect(buildHomeEtfRows(rows as unknown as Parameters<typeof buildHomeEtfRows>[0]).map((row) => row.code)).toEqual(["2", "1"]);
  });

  test("기준일이 있으면 날짜를, 없으면 기간만 쓴다", () => {
    expect(formatFlowBasis("2026-12-11", 5)).toBe("12월 11일까지 5거래일");
    expect(formatFlowBasis(null, 5)).toBe("최근 5거래일");
  });

  test("로그아웃이면 등락 이유 바로가기가 없다", () => {
    expect(homeNavItems(false).map((item) => item.id)).toEqual(["flow", "sectors", "ranking", "move-reasons", "themes", "investors"]);
    expect(homeNavItems(true).map((item) => item.id)).not.toContain("move-reasons");
  });

  test("기준선 위로 올라간 마지막 구획을 고르고 끝까지 내리면 마지막 구획을 고른다", () => {
    const tops = [
      { id: "flow", top: -300 },
      { id: "sectors", top: 40 },
      { id: "ranking", top: 500 },
    ] as const;
    expect(activeHomeSection(tops, 72, false)).toBe("sectors");
    expect(activeHomeSection(tops, -400, false)).toBeNull();
    expect(activeHomeSection(tops, 72, true)).toBe("ranking");
  });

  test("커뮤니티 탭은 인기와 최신을 포함한다", () => {
    expect(HOME_COMMUNITY_TABS.map((tab) => tab.id)).toEqual(expect.arrayContaining(["popular"]));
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
