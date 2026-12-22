import { describe, expect, test } from "vitest";
import type { MoveReasonItem } from "../../api/generated/MoveReasonItem";
import type { MoveReasons } from "../../api/generated/MoveReasons";
import { moveReasonCard } from "./moveReasonModel";

const NINE_41_KST = Date.UTC(2026, 11, 22, 0, 41) / 1000;
const NINE_45_KST = Date.UTC(2026, 11, 22, 0, 45) / 1000;

const news: MoveReasonItem = { since: NINE_41_KST, detail: { kind: "news", reason: "HBM 공급 계약", press: "이데일리", articleTime: "09:40:00", title: "[특징주] 삼성전자 강세" } };
const themeDetail = { kind: "theme", source: "recommended", themeName: "반도체", memberCount: 12, sameDirectionCount: 10, averageChangePct: 2.1, peers: [{ code: "000660", name: "SK하이닉스", changePct: 4.4 }] } satisfies MoveReasonItem["detail"];
const theme: MoveReasonItem = {
  since: NINE_45_KST,
  detail: themeDetail,
};

describe("moveReasonCard", () => {
  test("news makes the why badge and lists every open reason", () => {
    const card = moveReasonCard({ symbol: "005930", direction: "up", items: [news, theme] });
    expect(card?.badge).toBe("왜 올랐지?");
    expect(card?.title).toBe("오른 이유");
    expect(card?.rows.map((row) => [row.label, row.message, row.source, row.since])).toEqual([
      ["뉴스", "HBM 공급 계약", "이데일리 09:40 · [특징주] 삼성전자 강세", "09:41부터"],
      ["추천 테마", "반도체 12종목 중 10종목 상승", "테마 평균 +2.10%", "09:45부터"],
    ]);
    expect(card?.rows[1]?.peers).toEqual([{ name: "SK하이닉스", change: "+4.40%", up: true }]);
  });

  test("a theme alone names the theme that moved together", () => {
    const down: MoveReasons = { symbol: "090710", direction: "down", items: [{ since: NINE_45_KST, detail: { ...themeDetail, themeName: "로봇", source: "kiwoom" } }] };
    const card = moveReasonCard(down);
    expect(card?.badge).toBe("로봇 동반 하락");
    expect(card?.title).toBe("내린 이유");
    expect(card?.rows[0]?.label).toBe("키움 테마");
  });

  test("no open reason hides the badge", () => {
    expect(moveReasonCard({ symbol: "005930", direction: null, items: [] })).toBeNull();
  });
});
