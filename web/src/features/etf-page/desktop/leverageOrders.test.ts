import { expect, test } from "vitest";
import type { EtfLeverageRow } from "../../../api/generated/EtfLeverageRow";
import { leverageHeadline, leverageOrder } from "./leverageOrders";

const ROW: EtfLeverageRow = {
  target: "kospi200",
  rateCode: "069500",
  exposures: [{ date: "2026-12-23", fullMoveWon: 10e12, funds: [] }, { date: "2026-12-22", fullMoveWon: 5e12, funds: [] }],
  usualWon: 1e11,
  usualDays: 20,
};

test("등락률이 나온 날보다 앞선 ETF 크기로 셈한다", () => {
  expect(leverageOrder(ROW, 2, "2026-12-23")).toEqual({ target: "kospi200", won: 1e11, timesUsual: 1 });
  expect(leverageOrder(ROW, -2, "2026-12-24")).toEqual({ target: "kospi200", won: -2e11, timesUsual: 2 });
  expect(leverageOrder({ ...ROW, exposures: [] }, 2, null)).toBeNull();
});

test("머리 문장은 더한 금액과 평소보다 큰 줄을 말한다", () => {
  expect(leverageHeadline([leverageOrder(ROW, 2, "2026-12-24")!])).toBe("지금 등락률로 마감하면 모두 더해 약 2,000억원어치를 사야 합니다. 코스피200이 평소의 2.0배로 가장 큽니다");
  expect(leverageHeadline([leverageOrder(ROW, 0, "2026-12-24")!])).toBe("지금 등락률로 마감하면 사고팔 금액이 거의 없습니다");
  expect(leverageHeadline([])).toBeNull();
});
