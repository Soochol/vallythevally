import { expect, test } from "vitest";
import { frameFromRows } from "./sampleFrames";
import { FLOW_DAY_END, FLOW_DAY_START, flowTimeDomain, formatMinute, minuteToX, nearestIndex, visibleCount, xToMinute } from "./timeAxis";

const at = (hour: number, minute: number) => hour * 60 + minute;

test("가로축은 09:00~15:30 하루 전체로 고정한다", () => {
  const empty = frameFromRows([]);
  expect(flowTimeDomain(empty, 0)).toEqual({ min: FLOW_DAY_START, max: FLOW_DAY_END });
  const early = frameFromRows([{ minute: at(9, 1), main: 100 }, { minute: at(9, 2), main: 101 }]);
  expect(flowTimeDomain(early, 2)).toEqual({ min: at(9, 0), max: at(15, 30) });
});

test("장전·장후 체결이 있으면 그 구간만큼 축을 넓힌다", () => {
  const frame = frameFromRows([{ minute: at(8, 0), main: 100 }, { minute: at(12, 0), main: 100 }, { minute: at(15, 59), main: 100 }]);
  expect(flowTimeDomain(frame, 3)).toEqual({ min: at(8, 0), max: at(15, 59) });
  expect(flowTimeDomain(frame, 2)).toEqual({ min: at(8, 0), max: at(15, 30) });
});

test("분과 가로 위치를 서로 바꾼다", () => {
  const domain = { min: 540, max: 930 };
  expect(minuteToX(540, domain, 10, 390)).toBe(10);
  expect(minuteToX(930, domain, 10, 390)).toBe(400);
  expect(xToMinute(minuteToX(735, domain, 10, 390), domain, 10, 390)).toBeCloseTo(735);
});

test("복기 시각까지만 센다", () => {
  const frame = frameFromRows([540, 541, 545, 600].map((minute) => ({ minute, main: 100 })));
  expect(visibleCount(frame, null)).toBe(4);
  expect(visibleCount(frame, 539)).toBe(0);
  expect(visibleCount(frame, 541)).toBe(2);
  expect(visibleCount(frame, 544)).toBe(2);
  expect(visibleCount(frame, 999)).toBe(4);
});

test("포인터 분에 가장 가까운 점을 고르고 보이는 점 밖은 고르지 않는다", () => {
  const frame = frameFromRows([540, 541, 545, 600].map((minute) => ({ minute, main: 100 })));
  expect(nearestIndex(frame, 4, 543)).toBe(1);
  expect(nearestIndex(frame, 4, 544)).toBe(2);
  expect(nearestIndex(frame, 4, 0)).toBe(0);
  expect(nearestIndex(frame, 3, 900)).toBe(2);
  expect(nearestIndex(frame, 0, 541)).toBe(-1);
});

test("분을 시각 글자로 바꾼다", () => {
  expect(formatMinute(540)).toBe("09:00");
  expect(formatMinute(930)).toBe("15:30");
  expect(formatMinute(485)).toBe("08:05");
});
