import { describe, expect, test } from "vitest";
import { MINUS } from "../../lib/format";
import { apiUnitOf, formatCloseWon, formatDayLong, formatDayShort, formatNet, formatTraded } from "./columns";
import { tableColumnsFor } from "./tableColumns";

describe("일별 투자자 값 표기", () => {
  test("억 단위는 부호와 함께 만·억·조로 줄여 적는다", () => {
    expect(formatNet(0, "eok")).toBe("0");
    expect(formatNet(50, "eok")).toBe("+5,000만");
    expect(formatNet(-950, "eok")).toBe(`${MINUS}9.5억`);
    expect(formatNet(-123_400, "eok")).toBe(`${MINUS}1,234억`);
    expect(formatNet(1_200_000, "eok")).toBe("+1.2조");
  });

  test("백만과 주는 온전한 수로 적고, 칸이 좁으면 줄여 적는다", () => {
    expect(formatNet(1_250, "million")).toBe("+1,250");
    expect(formatNet(-1_234_567, "shares")).toBe(`${MINUS}1,234,567`);
    expect(formatNet(-1_234_567, "shares", 60)).toBe(`${MINUS}123만`);
    expect(formatNet(1_234_567, "million", 60)).toBe("+1.2조");
  });

  test("산 쪽과 판 쪽은 부호 없이 고른 단위로 적는다", () => {
    expect(formatTraded(508_200_000_000, 2_800_000, "eok")).toBe("5,082억");
    expect(formatTraded(508_200_000_000, 2_800_000, "million")).toBe("508,200");
    expect(formatTraded(508_200_000_000, 2_800_000, "shares")).toBe("2,800,000");
  });

  test("일자와 종가 형식을 맞춘다", () => {
    expect(formatDayShort("2026-11-09")).toBe("11/09");
    expect(formatDayLong("2026-11-09")).toBe("11월 9일");
    expect(formatCloseWon(61_300)).toBe("61,300");
    expect(formatCloseWon(0)).toBe("—");
  });

  test("억과 백만은 amount, 주는 shares API 단위로 매핑된다", () => {
    expect([apiUnitOf("eok"), apiUnitOf("million"), apiUnitOf("shares")]).toEqual(["amount", "amount", "shares"]);
  });
});

describe("tableColumnsFor", () => {
  test("폭이 좁으면 종가, 등락률 순서로 뺀다", () => {
    const shown = (width: number) => (({ close, rate }) => [close, rate])(tableColumnsFor("all", width, 14));
    expect([440, 439, 340, 300].map(shown)).toEqual([[true, true], [false, true], [false, true], [false, false]]);
  });

  test("기관은 폭에 따라 다섯, 넷, 셋을 보이고 자리가 남을 때만 등락률을 더한다", () => {
    expect([480, 400, 340, 300].map((width) => tableColumnsFor("institution", width, 14).lineCount)).toEqual([5, 5, 4, 3]);
    expect([480, 400].map((width) => tableColumnsFor("institution", width, 14).rate)).toEqual([true, false]);
  });

  test("한 투자자만 보면 산 금액·판 금액·순매수 세 칸이다", () => {
    expect(tableColumnsFor("foreign", 480, 14)).toMatchObject({ close: true, rate: true, lineCount: 1, count: 6 });
  });

  test("글자가 커도 금액 칸은 여섯 자리 금액이 들어갈 폭을 지킨다", () => {
    const widths = [300, 330, 360, 400, 440, 480, 640];
    const narrow = [11, 13, 14, 15].flatMap((font) => (["all", "foreign", "institution"] as const).flatMap((party) => widths.map((width) => tableColumnsFor(party, width, font).amountPx >= font * 3.8)));
    expect(narrow).not.toContain(false);
  });
});
