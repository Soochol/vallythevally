import { expect, test } from "vitest";
import type { StockBusiness } from "../../api/generated/StockBusiness";
import { mixNote, partNotes, shareText } from "./businessModel";

const part = (amount: number | null, before: number | null) => ({ name: "가전", about: "냉장고", share: 0.5, amount, before });
const business = (given: Partial<StockBusiness>): StockBusiness => ({ line: "가전을 파는 회사입니다", receiptNo: "1", year: 2025, quarter: 4, basis: "segment", parts: [], overlaps: false, ...given });

test("매출 구성은 아는 것만 적고 1년 전이 없으면 견주지 않는다", () => {
  expect(partNotes(part(1.9484e12, 1.816e12))).toEqual(["냉장고", "1.9조, 1년 전보다 7% 늘어남"]);
  expect(partNotes(part(9e11, 1e12))).toEqual(["냉장고", "9,000억, 1년 전보다 10% 줄어듦"]);
  expect(partNotes(part(1e12, 1.001e12))).toEqual(["냉장고", "1.0조, 1년 전과 비슷함"]);
  expect(partNotes(part(null, null))).toEqual(["냉장고"]);
  expect([0.563, 0.004].map(shareText)).toEqual(["56%", "1% 미만"]);
});

test("기간과 나눈 기준을 적고 내부 거래가 섞이면 어림값이라고 알린다", () => {
  expect(mixNote(business({}))).toBe("2025년 매출, 사업별");
  expect(mixNote(business({ quarter: 3, basis: "region" }))).toBe("2025년 1~3분기 매출, 고객이 있는 지역별");
  expect(mixNote(business({ overlaps: true }))).toContain("어림값");
});
