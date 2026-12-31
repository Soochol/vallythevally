import { expect, test } from "vitest";
import { columnTemplate, fitWatchRow, fittedWidth, lineFittedWidth, WATCH_MIN_COLUMN_WIDTH } from "./columns";

const BOTH = ["program", "whale"] as const;

test("켠 열은 오늘의 선 옆에 들 때까지 고래, 프로그램 차례로 빠진다", () => {
  expect(fitWatchRow(BOTH, 520, 13).shown).toEqual(["program", "whale"]);
  expect(fitWatchRow(BOTH, 519, 13).shown).toEqual(["program"]);
  expect(fitWatchRow(BOTH, 448, 13).shown).toEqual(["program"]);
  expect(fitWatchRow(BOTH, 447, 13).shown).toEqual([]);
  expect(fitWatchRow(["whale"], 448, 13).shown).toEqual(["whale"]);
});

test("오늘의 선은 310px부터 제 자리를 갖고 그보다 좁으면 글자 뒤로 간다", () => {
  expect(fitWatchRow([], 310, 14).line).toBe("column");
  expect(fitWatchRow([], 309, 14).line).toBe("backdrop");
  expect(lineFittedWidth(14)).toBe(24 + 30 + 8 + 104 + 8 + 82 + 8 + 46);
});

test("폭은 13px보다 큰 행 글자에서만 늘고 로고 칸은 그대로다", () => {
  expect(fittedWidth(["program"], 14)).toBe(24 + 30 + 8 + 104 + 8 + 82 + 8 + 126 + 8 + 69);
  expect(fittedWidth(["program"], 11)).toBe(fittedWidth(["program"], 13));
  expect(columnTemplate({ shown: [], line: "backdrop" }, 13)).toBe("30px minmax(0,1fr) 76px");
  expect(columnTemplate({ shown: ["program"], line: "column" }, 13)).toBe("30px minmax(96px,0.7fr) minmax(46px,1fr) 64px 76px");
});

test("배열 칸의 최소 폭은 242px이다", () => {
  expect(WATCH_MIN_COLUMN_WIDTH).toBe(242);
});

test("밀도별 좌우 여백이 선과 켠 열의 경계 폭에 함께 든다", () => {
  expect(fittedWidth(BOTH, 13, 6)).toBe(fittedWidth(BOTH, 13, 12) - 12);
  expect(fitWatchRow(BOTH, 520, 13, 18).shown).toEqual(["program"]);
  expect(fitWatchRow([], 298, 13, 6).line).toBe("column");
});
