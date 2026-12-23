import { expect, test } from "vitest";
import { axisDate, endLabels, gainText, holdoutFrom } from "./chartLabels";

test("끝 이름표는 시작보다 얼마인지 말하고 서로 겹치지 않게 벌어진다", () => {
  const labels = endLabels(
    [
      { key: "b", name: "내 전략", values: [100, 110] },
      { key: "bench", name: "코스피", values: [100, 109.9, null] },
      { key: "ghost", name: "비용이 없다면", values: [null, null] },
    ],
    () => 0.99,
  );
  expect(labels.map((label) => label.text)).toEqual(["+10%", "+9.9%"]);
  expect(labels[1]!.at - labels[0]!.at).toBeCloseTo(0.13);
  expect(labels[1]!.at).toBeLessThanOrEqual(1);
});

test("떼어 둔 구간은 보이는 범위 안에서만 칠한다", () => {
  const dates = ["2025-01-02", "2025-02-03", "2025-03-04"];
  expect(holdoutFrom(dates, "2025-02-01", { from: 0, to: 2 })).toBe(0.5);
  expect(holdoutFrom(dates, "2025-01-01", { from: 1, to: 2 })).toBe(0);
  expect(holdoutFrom(dates, "2026-01-01", { from: 0, to: 2 })).toBeNull();
  expect(holdoutFrom(dates, null, { from: 0, to: 2 })).toBeNull();
});

test("축은 처음·증감률·달과 해로 읽는다", () => {
  expect(gainText(100)).toBe("처음");
  expect(gainText(90)).toBe("−10%");
  expect(axisDate("2025-04-01", "25-04")).toBe("4월");
  expect(axisDate("2025-01-02", "2025")).toBe("2025년");
});
