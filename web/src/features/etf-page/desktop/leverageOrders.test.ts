import { expect, test } from "vitest";
import type { EtfLeverageRow } from "../../../api/generated/EtfLeverageRow";
import { leverageHeadline, leverageOrder, orderText, timesText } from "./leverageOrders";

const ROW: EtfLeverageRow = {
  target: "kospi200",
  rateCode: "069500",
  exposures: [{ date: "2026-12-23", fullMoveWon: 10e12, funds: [] }, { date: "2026-12-22", fullMoveWon: 5e12, funds: [] }],
  usualWon: 1e11,
  usualDays: 20,
};

test("등락률이 나온 날보다 앞선 ETF 크기로 셈한다", () => {
  expect(leverageOrder(ROW, 2, "2026-12-23")).toEqual({ target: "kospi200", sizedOn: "2026-12-22", funds: [], won: 1e11, timesUsual: 1 });
  expect(leverageOrder(ROW, -2, "2026-12-24")).toEqual({ target: "kospi200", sizedOn: "2026-12-23", funds: [], won: -2e11, timesUsual: 2 });
  expect(leverageOrder({ ...ROW, exposures: [] }, 2, null)).toBeNull();
});

test("오르면 사야 하고 내리면 팔아야 하며 작으면 거의 없다고 말한다", () => {
  expect(orderText(leverageOrder(ROW, 2, "2026-12-24")!)).toBe("약 2,000억원 사야 함");
  expect(orderText(leverageOrder(ROW, -2, "2026-12-24")!)).toBe("약 2,000억원 팔아야 함");
  expect(orderText(leverageOrder(ROW, 0, "2026-12-24")!)).toBe("거의 없음");
  expect([2, 1, 0.1].map(timesText)).toEqual(["평소의 2.0배", "평소 수준", "평소보다 적음"]);
});

test("머리 문장은 더한 금액과 평소보다 큰 줄을 말한다", () => {
  expect(leverageHeadline([leverageOrder(ROW, 2, "2026-12-24")!], false)).toBe("지금 등락률로 마감하면 모두 더해 약 2,000억원어치를 사야 합니다. 코스피200이 평소의 2.0배로 가장 큽니다");
  expect(leverageHeadline([leverageOrder(ROW, 0, "2026-12-24")!], true)).toBe("이대로 마감하면 사고팔 금액이 거의 없습니다");
  expect(leverageHeadline([], false)).toBeNull();
});
