import { describe, expect, test } from "vitest";
import type { MoveReasonItem } from "../../api/generated/MoveReasonItem";
import type { MoveReasons } from "../../api/generated/MoveReasons";
import {
  formatDayMove,
  formatMoveReasonPrimary,
  formatMoveReasonSince,
  formatNewsReason,
  formatThemeMoveLabel,
  moveReasonCard,
  moveReasonDayCard,
  moveReasonDayLabel,
  moveReasonHistoryLine,
  shownDayLabel,
} from "./moveReasonModel";
import type { MoveReasonHistoryDay } from "../../api/generated/MoveReasonHistoryDay";
import { MOVE_REASON_HISTORY_PAGE_DAYS, nextMoveReasonHistoryPage } from "../../session/moveReasons";

const NINE_41_KST = Date.UTC(2026, 11, 22, 0, 41) / 1000;
const NINE_45_KST = Date.UTC(2026, 11, 22, 0, 45) / 1000;

const news: MoveReasonItem = { since: NINE_41_KST, detail: { kind: "news", reason: "HBM 공급 계약", press: "이데일리", articleTime: "09:40:00", title: "[특징주] 삼성전자 강세" } };
const themeDetail = { kind: "theme", source: "recommended", themeName: "반도체", memberCount: 12, sameDirectionCount: 10, averageChangePct: 2.1, peers: [{ code: "000660", name: "SK하이닉스", changePct: 4.4 }] } satisfies MoveReasonItem["detail"];
const theme: MoveReasonItem = {
  since: NINE_45_KST,
  detail: themeDetail,
};

describe("moveReasonCard", () => {
  test("a rising symbol lists every open reason", () => {
    const card = moveReasonCard({ symbol: "005930", direction: "up", items: [news, theme] });
    expect(card?.direction).toBe("up");
    expect(card?.rows.map((row) => [row.label, row.message, row.source, row.since])).toEqual([
      ["뉴스", "HBM 공급 계약", "이데일리 09:40 · [특징주] 삼성전자 강세", "09:41부터"],
      ["추천 테마", "반도체 12종목 중 10종목 상승", "테마 평균 +2.10%", "09:45부터"],
    ]);
    expect(card?.rows[1]?.peers).toEqual([{ name: "SK하이닉스", change: "+4.40%", up: true }]);
  });

  test("a theme alone still answers why the symbol fell", () => {
    const down: MoveReasons = { symbol: "090710", direction: "down", items: [{ since: NINE_45_KST, detail: { ...themeDetail, themeName: "로봇", source: "kiwoom" } }] };
    const card = moveReasonCard(down);
    expect(card?.direction).toBe("down");
    expect(card?.rows[0]?.label).toBe("테마");
    expect(card?.rows[0]?.message).toBe("로봇 12종목 중 10종목 하락");
  });

  test("전 거래일 기사에는 날짜를 붙이고 오늘 기사에는 시각만 보인다", () => {
    const sourceOf = (articleDate: string) =>
      moveReasonCard({
        symbol: "005930",
        direction: "up",
        items: [{ since: NINE_41_KST, detail: { kind: "news", reason: "HBM 공급 계약", press: "이데일리", articleTime: "17:20:00", title: "", articleDate } }],
      })?.rows[0]?.source;
    expect(sourceOf("2026-12-21")).toBe("이데일리 12/21 17:20");
    expect(sourceOf("2026-12-22")).toBe("이데일리 17:20");
  });

  test("테마 글에서 온 이유는 테마 이름을 앞에 붙인다", () => {
    expect(formatNewsReason("특검 의견서 제출", "정치/인맥(오세훈)")).toBe("오세훈 테마 · 특검 의견서 제출");
    expect(formatNewsReason("수주 기대", "조선")).toBe("조선 테마 · 수주 기대");
    expect(formatNewsReason("수주 기대")).toBe("수주 기대");
  });

  test("no open reason hides the badge", () => {
    expect(moveReasonCard({ symbol: "005930", direction: null, items: [] })).toBeNull();
  });
});

describe("moveReasonModel shared formatters", () => {
  test("보는 날과 방향을 한마디로 적는다", () => {
    expect(formatDayMove(shownDayLabel(null, "2026-12-29"), "up")).toBe("오늘 오름");
    expect(formatDayMove(shownDayLabel("2026-12-24", "2026-12-29"), "down")).toBe("12월 24일 내림");
  });

  test("formatMoveReasonSince renders KST HH:MM부터", () => {
    expect(formatMoveReasonSince(NINE_41_KST)).toBe("09:41부터");
    expect(formatMoveReasonSince(Date.UTC(2026, 11, 22, 6, 5) / 1000)).toBe("15:05부터");
  });

  test("formatThemeMoveLabel joins theme name and direction", () => {
    expect(formatThemeMoveLabel("로봇", "up")).toBe("로봇 동반 상승");
    expect(formatThemeMoveLabel("로봇", "down")).toBe("로봇 동반 하락");
  });

  test("formatMoveReasonPrimary formats news press trimming and theme labels", () => {
    expect(
      formatMoveReasonPrimary({ kind: "news", reason: "HBM 공급 계약", press: " 이데일리 ", articleTime: "09:40:00" }, "up"),
    ).toEqual({ kind: "news", text: "HBM 공급 계약", press: "이데일리" });
    expect(
      formatMoveReasonPrimary({ kind: "news", reason: "실적 가이던스 하향", press: "   ", articleTime: "09:42:00" }, "down"),
    ).toEqual({ kind: "news", text: "실적 가이던스 하향", press: null });
    expect(
      formatMoveReasonPrimary({ kind: "theme", source: "kiwoom", themeName: "로봇", sameDirectionCount: 8 }, "up"),
    ).toEqual({ kind: "theme", text: "로봇 동반 상승" });
    expect(
      formatMoveReasonPrimary({ kind: "theme", source: "recommended", themeName: "로봇", sameDirectionCount: 7 }, "down"),
    ).toEqual({ kind: "theme", text: "로봇 동반 하락" });
  });
});

const historyNews = { since: NINE_41_KST, heldSecs: 600, detail: news.detail };

const bothWays = (up: number, down: number): MoveReasonHistoryDay => ({
  date: "2026-12-22",
  moves: [
    { direction: "down", peakChangePct: down, reasons: [{ since: NINE_45_KST, heldSecs: 60, detail: { ...themeDetail, themeName: "로봇" } }] },
    { direction: "up", peakChangePct: up, reasons: [historyNews] },
  ],
});

describe("moveReasonModel history", () => {
  test("a day with both directions shows the larger move", () => {
    expect(moveReasonDayCard(bothWays(4.2, -7.5))?.direction).toBe("down");
    expect(moveReasonDayCard(bothWays(9.1, -7.5))?.direction).toBe("up");
    expect(moveReasonDayCard(bothWays(7.5, -7.5))?.direction).toBe("up");
  });

  test("a line carries the date, the peak and the first reason's card message", () => {
    expect(moveReasonHistoryLine(bothWays(4.2, -7.5), "2026-12-29")).toEqual({
      date: "2026-12-22",
      label: "12월 22일",
      direction: "down",
      peak: "−7.50%",
      message: "로봇 12종목 중 10종목 하락",
    });
  });

  test("a date in another year carries the year", () => {
    expect(moveReasonDayLabel("2026-12-24", "2027-01-04")).toBe("2026년 12월 24일");
  });

  test("a day without reasons has no card and no line", () => {
    const empty: MoveReasonHistoryDay = { date: "2026-12-22", moves: [] };
    expect(moveReasonDayCard(empty)).toBeNull();
    expect(moveReasonHistoryLine(empty, "2026-12-29")).toBeNull();
  });

  test("a full page continues before its oldest day and a short page ends the list", () => {
    const page = (count: number) => ({
      symbol: "005930",
      days: Array.from({ length: count }, (_, index) => ({ date: `2026-11-${String(count - index).padStart(2, "0")}`, moves: [] })),
    });
    expect(nextMoveReasonHistoryPage(page(MOVE_REASON_HISTORY_PAGE_DAYS))).toBe("2026-11-01");
    expect(nextMoveReasonHistoryPage(page(MOVE_REASON_HISTORY_PAGE_DAYS - 1))).toBeUndefined();
  });
});
