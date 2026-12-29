import { describe, expect, test } from "vitest";
import type { HeatmapBoardTheme } from "../../api/generated/HeatmapBoardTheme";
import type { MoveReasonListEntry } from "../../api/generated/MoveReasonListEntry";
import type { RankingRow } from "../../api/generated/RankingRow";
import {
  buildHomeEtfRows,
  buildHomeMoveReasonRows,
  buildHomeThemeRows,
  buildRankingTitle,
  buildThemeTitle,
  formatFlowBasis,
  HOME_COMMUNITY_TABS,
  HOME_MOVE_REASON_LIMIT,
  layoutThemeStrip,
  pickThemeReason,
} from "./homeModel";
import type { HomeStock } from "./homeStocks";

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
    const falling = buildHomeThemeRows(themes, stocks, "down");
    expect(buildThemeTitle(rising, falling)).toBe("나 테마가 4.0%로 가장 많이 올랐고, 다 테마가 3.0%로 가장 많이 내렸습니다");
    expect(buildThemeTitle(rising, [])).toBe("나 테마가 4.0%로 가장 많이 올랐습니다");
    expect(buildThemeTitle([], falling)).toBe("다 테마가 3.0%로 가장 많이 내렸습니다");
    expect(buildThemeTitle([], [])).toBeNull();
  });

  test("거래대금이 가장 큰 종목과 가장 많이 움직인 종목의 이름을 그 점 아래에 놓고, 겹치면 큰 종목만 남긴다", () => {
    const lead = stock("L", 1, 900, "대표종목");
    const mover = stock("R", 25, 10, "급등종목");
    const strip = layoutThemeStrip([lead, mover], 900, "up");
    expect(strip.labels.map((label) => label.text)).toEqual(["대표종목", "급등종목"]);
    expect(strip.labels.map((label) => label.x)).toEqual(strip.dots.map((dot) => dot.x));
    expect(layoutThemeStrip([lead, stock("N", 1.2, 10, "이웃")], 900, "up").labels.map((label) => label.text)).toEqual(["대표종목"]);
    expect(layoutThemeStrip([stock("L", 3, 900, "큰종목"), stock("D", -20, 10, "급락종목")], 900, "down").labels.map((label) => label.text)).toEqual(["큰종목", "급락종목"]);
    expect(layoutThemeStrip([], 900, "up")).toEqual({ dots: [], labels: [], reason: null });
  });

  const newsOf = (code: string, reason: string, disclosure = false): [string, MoveReasonListEntry] => [
    code,
    { symbol: code, name: code, direction: "up", changePct: 5, changePctAt: 0, since: 0, primary: { kind: "news", reason, press: "", articleTime: "", disclosure } },
  ];

  test("테마의 이유는 뉴스를 공시보다 먼저, 그중 거래대금이 큰 종목의 것을 고르고 테마와 반대로 움직인 종목은 뺀다", () => {
    const stocks = [stock("반대", -2, 900), stock("공시", 5, 800), stock("큰", 6, 700, "큰종목"), stock("작은", 9, 10)];
    const reasons = new Map([newsOf("반대", "악재"), newsOf("공시", "공급계약", true), newsOf("큰", "[특징주] 큰종목, 수주 소식"), newsOf("작은", "신약")]);
    expect(pickThemeReason(stocks, reasons, "up")).toEqual({ code: "큰", text: "수주 소식" });
    expect(pickThemeReason(stocks.slice(0, 2), reasons, "up")).toEqual({ code: "공시", text: "공급계약" });
    expect(pickThemeReason(stocks, new Map([newsOf("큰", "큰종목·다른종목, 동반 강세")]), "up")).toEqual({ code: "큰", text: "큰종목·다른종목, 동반 강세" });
    expect(pickThemeReason(stocks, new Map(), "up")).toBeNull();
  });

  test("이유는 그 종목 이름 옆 빈 쪽에 놓고, 자리가 모자라면 줄이고, 겹치는 이름은 뺀다", () => {
    const top = stock("T", 28, 900, "급등종목");
    const small = stock("S", 5, 10, "작은종목");
    const up = layoutThemeStrip([top, small], 900, "up", { code: "T", text: "공급계약 체결 소식" });
    expect(up.labels.map((label) => label.text)).toEqual(["급등종목"]);
    expect(up.reason).toMatchObject({ text: "공급계약 체결 소식", anchor: "end" });
    expect(up.reason!.x).toBeLessThan(up.labels[0]!.x);

    const other = layoutThemeStrip([top, small], 900, "up", { code: "S", text: "수주" });
    expect(other.labels.map((label) => label.text)).toEqual(["작은종목", "급등종목"]);

    const down = layoutThemeStrip([stock("D", -25, 900, "급락종목")], 900, "down", { code: "D", text: "가".repeat(200) });
    expect(down.reason).toMatchObject({ anchor: "start" });
    expect(down.reason!.text.endsWith("…")).toBe(true);
    expect(down.reason!.x + down.reason!.text.length * 14).toBeLessThanOrEqual(900);

    expect(layoutThemeStrip([top], 300, "up", { code: "T", text: "수주" }).reason).toBeNull();
  });

});

describe("홈 ETF와 커뮤니티", () => {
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
