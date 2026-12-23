import { expect, test } from "vitest";
import { changeFittedWidth, columnTemplate, fitWatchRow, fittedWidth, WATCH_MIN_COLUMN_WIDTH } from "./columns";

const BOTH = ["program", "whale"] as const;

test("켠 열은 창 폭에 들 때까지 고래, 프로그램 차례로 빠지고 이름 칸 최소 폭은 지킨다", () => {
  expect(fitWatchRow(BOTH, 386, 13).shown).toEqual(["program", "whale"]);
  expect(fitWatchRow(BOTH, 385, 13).shown).toEqual(["program"]);
  expect(fitWatchRow(BOTH, 314, 13).shown).toEqual(["program"]);
  expect(fitWatchRow(BOTH, 313, 13).shown).toEqual([]);
  expect(fitWatchRow(["whale"], 314, 13).shown).toEqual(["whale"]);
  expect(fitWatchRow([], 0, 13)).toEqual({ shown: [], withChange: false });
});

test("등락 금액은 이름 칸이 넉넉할 때만 등락률 앞에 붙고, 열을 켜면 켠 열 폭만큼 넓어야 붙는다", () => {
  expect(fitWatchRow([], 332, 13).withChange).toBe(true);
  expect(fitWatchRow([], 331, 13).withChange).toBe(false);
  expect(fitWatchRow(["program"], 404, 13)).toEqual({ shown: ["program"], withChange: true });
  expect(fitWatchRow(["program"], 403, 13)).toEqual({ shown: ["program"], withChange: false });
});

test("행 글자가 커져도 등락 금액이 붙는 이름 칸 기준은 150px 그대로다", () => {
  expect(changeFittedWidth([], 14)).toBe(24 + 30 + 8 + 150 + 8 + 121);
  expect(fitWatchRow([], 341, 14).withChange).toBe(true);
  expect(fitWatchRow([], 340, 14).withChange).toBe(false);
});

test("폭은 13px보다 큰 행 글자에서만 늘고 로고 칸은 그대로다", () => {
  expect(fittedWidth(["program"], 13)).toBe(24 + 30 + 8 + 96 + 8 + 64 + 8 + 76);
  expect(fittedWidth(["program"], 14)).toBe(24 + 30 + 8 + 104 + 8 + 69 + 8 + 82);
  expect(fittedWidth(["program"], 11)).toBe(fittedWidth(["program"], 13));
  expect(columnTemplate({ shown: [], withChange: true }, 13)).toBe("30px minmax(0,1fr) 112px");
  expect(columnTemplate({ shown: ["program"], withChange: false }, 13)).toBe("30px minmax(0,1fr) 64px 76px");
  expect(columnTemplate({ shown: ["program"], withChange: false }, 14)).toBe("30px minmax(0,1fr) 69px 82px");
});

test("배열 칸의 최소 폭은 242px이다", () => {
  expect(WATCH_MIN_COLUMN_WIDTH).toBe(242);
});

test("밀도별 좌우 여백이 켠 열과 등락 금액의 경계 폭에 함께 든다", () => {
  expect(fittedWidth(BOTH, 13, 6)).toBe(fittedWidth(BOTH, 13, 12) - 12);
  expect(changeFittedWidth([], 13, 18)).toBe(changeFittedWidth([], 13, 12) + 12);
  expect(fitWatchRow(BOTH, 386, 13, 18).shown).toEqual(["program"]);
  expect(fitWatchRow(BOTH, 374, 13, 6).shown).toEqual(["program", "whale"]);
});
