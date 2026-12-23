import { describe, expect, test } from "vitest";
import type { MoveReasonItem } from "../../api/generated/MoveReasonItem";
import type { MoveReasons } from "../../api/generated/MoveReasons";
import {
  formatMoveReasonPrimary,
  formatMoveReasonSince,
  formatThemeMoveLabel,
  MOVE_REASON_WHY,
  moveReasonCard,
} from "./moveReasonModel";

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
    expect(card?.title).toBe("오른 이유");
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
    expect(card?.title).toBe("내린 이유");
    expect(card?.rows[0]?.label).toBe("테마");
    expect(card?.rows[0]?.message).toBe("로봇 12종목 중 10종목 하락");
  });

  test("no open reason hides the badge", () => {
    expect(moveReasonCard({ symbol: "005930", direction: null, items: [] })).toBeNull();
  });
});

describe("moveReasonModel shared formatters", () => {
  test("MOVE_REASON_WHY matches direction phrases", () => {
    expect(MOVE_REASON_WHY).toEqual({ up: "왜 올랐지?", down: "왜 내렸지?" });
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
