import { describe, expect, test } from "vitest";
import type { CompanyInventory } from "../../api/generated/CompanyInventory";
import type { FinancialsPage } from "../../api/generated/FinancialsPage";
import type { InventoryParts } from "../../api/generated/InventoryParts";
import { companyBook, spansOf } from "./figuresModel";
import { inventoryNote, inventoryQuarters, segmentChoices, shownParts, WHOLE_COMPANY } from "./inventoryModel";

const jo = (finished: number, inProgress: number, materials: number, other = 0): InventoryParts => ({ finished: finished * 1e12, inProgress: inProgress * 1e12, materials: materials * 1e12, other: other * 1e12 });
const held = (year: number, quarter: number, whole: InventoryParts, segments: CompanyInventory["segments"] = []): CompanyInventory => ({ year, quarter, whole, segments });
const noteOf = (...inventories: CompanyInventory[]) => inventoryNote(inventoryQuarters(inventories, WHOLE_COMPANY));

describe("재고", () => {
  test("고르는 부문은 최근 분기의 것이고 띄어쓰기나 사업부문 표기가 달라도 같은 부문으로 잇는다", () => {
    const inventories = [
      held(2026, 1, jo(3, 0, 0), [{ name: "가 부문", parts: jo(1, 0, 0) }, { name: "나 부문", parts: jo(2, 0, 0) }]),
      held(2025, 4, jo(2, 0, 0), [{ name: "가사업부문", parts: jo(2, 0, 0) }, { name: "옛 부문", parts: jo(1, 0, 0) }]),
    ];
    expect(segmentChoices(inventories).map(({ label }) => label)).toEqual(["회사 전체", "가 부문", "나 부문"]);
    const [, first] = segmentChoices(inventories);
    expect(inventoryQuarters(inventories, first!.value).map(({ year, parts }) => [year, parts.finished])).toEqual([[2025, 2e12], [2026, 1e12]]);
    expect(segmentChoices([held(2026, 1, jo(1, 0, 0))])).toEqual([]);
  });

  test("표기만 다른 줄 알았던 두 부문이 한 분기에 함께 있으면 따로 고른다", () => {
    const inventories = [held(2026, 1, jo(3, 0, 0), [{ name: "기타", parts: jo(1, 0, 0) }, { name: "기타 부문", parts: jo(2, 0, 0) }])];
    const choices = segmentChoices(inventories).slice(1).map(({ value }) => value);
    expect(choices.map((value) => inventoryQuarters(inventories, value)[0]?.parts.finished)).toEqual([1e12, 2e12]);
  });

  test("영업이익보다 새 분기의 재고는 보이고 오래된 재고는 숨긴다", () => {
    const profits = { series: [{ metric: "operating_income", points: [{ businessYear: 2026, reportCode: "11012", status: "available", value: 1 }] }] } as unknown as FinancialsPage;
    const spansWith = (quarter: number) => spansOf(companyBook(profits, undefined, { symbol: "005930", quarters: [], years: [], inventories: [held(2026, quarter, jo(1, 0, 0))], restated: [], shareCount: null, announcedProfits: [], filings: [] }), "inventory");
    expect([1, 2, 3].map(spansWith)).toEqual([[], ["quarters"], ["quarters"]]);
  });

  test("0이 아닌 항목만 범례에 둔다", () => {
    expect(shownParts(inventoryQuarters([held(2026, 1, jo(0, 2, 1))], WHOLE_COMPANY)).map(({ key }) => key)).toEqual(["inProgress", "materials"]);
  });

  test("무엇이 늘고 줄었는지 말하되 까닭은 말하지 않는다", () => {
    expect(noteOf(held(2025, 3, jo(10, 20, 5)), held(2026, 3, jo(12, 30, 4)))).toBe("1년 전 35.0조에서 46.0조로 늘었습니다. 가장 많이 는 것은 반제품·재공품입니다. 재고가 늘었다고 안 팔린 것은 아니며, 늘어난 까닭은 이 숫자만으로 알 수 없습니다");
    expect(noteOf(held(2025, 3, jo(10, 20, 5)), held(2026, 3, jo(4, 21, 5)))).toContain("줄었습니다. 가장 많이 준 것은 완제품입니다. 재고가 줄었다고 잘 팔린 것은 아니며");
    expect(noteOf(held(2025, 3, jo(10, 0, 0)), held(2026, 3, jo(10, 0, 0)))).toBe("1년 전과 같은 10.0조입니다. 재고가 늘거나 준 까닭은 이 숫자만으로 알 수 없습니다");
    expect(noteOf(held(2026, 3, jo(10, 0, 0, -1)))).toMatch(/^'그 밖'은 빼는 금액이라 막대에는 없습니다\. 재고가/);
    expect(noteOf(held(2026, 3, jo(10, 0, 0)))).toBe("재고가 늘거나 준 까닭은 이 숫자만으로 알 수 없습니다");
  });
});
