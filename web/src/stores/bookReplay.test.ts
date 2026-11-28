import { beforeEach, expect, test } from "vitest";
import { barInterval } from "../chart/crosshairSync";
import { windowId } from "../layout/kinds";
import { useBookReplayStore } from "./bookReplay";

const NINE = Date.UTC(2026, 10, 23, 0, 0, 0) / 1000;
const store = () => useBookReplayStore.getState();

beforeEach(() => store().clear());

test("일봉은 가리켜도 기억하지 않고 같은 봉을 다시 가리키면 상태가 바뀌지 않는다", () => {
  const changes: unknown[] = [];
  const stop = useBookReplayStore.subscribe((state) => changes.push(state.pointed));
  store().point("005930", barInterval(NINE, "5m"));
  const first = store().pointed;
  expect(first).toEqual({ symbol: "005930", bar: barInterval(NINE, "5m"), close: null });

  store().point("005930", barInterval(NINE, "5m"));
  store().point("005930", null);
  store().point("000660", null);
  expect(store().pointed).toBe(first);
  expect(changes).toHaveLength(1);

  store().point("005930", barInterval(NINE, "5m"), 71_200);
  expect(store().pointed).toEqual({ symbol: "005930", bar: barInterval(NINE, "5m"), close: 71_200 });
  store().point("005930", barInterval(NINE, "5m"), 71_200);
  expect(changes).toHaveLength(2);

  store().point("005930", barInterval(NINE, "1m"));
  expect(store().pointed?.bar.period).toBe("1m");
  store().point("000660", barInterval(NINE, "5m"));
  expect(store().pointed?.symbol).toBe("000660");
  store().point("000660", barInterval(NINE, "D"));
  expect(store().pointed).toBeNull();
  expect(changes).toHaveLength(5);

  store().point("005930", barInterval(NINE, "60m"));
  store().clear();
  expect(store().pointed).toBeNull();
  stop();
});

test("호버 상태는 분봉만 즉시 반영하고 셀별로 비우며 point는 셀 ID를 함께 기록한다", () => {
  const cellA = windowId("cell-0");
  const cellB = windowId("cell-1");
  const bar = barInterval(NINE, "1m");

  store().setHovered({ cellId: cellA, symbol: "005930", bar, close: 71_000 });
  expect(store().hovered).toEqual({ cellId: cellA, symbol: "005930", bar, close: 71_000 });

  store().clearHovered(cellB);
  expect(store().hovered?.cellId).toBe(cellA);

  store().clearHovered(cellA);
  expect(store().hovered).toBeNull();

  store().setHovered({ cellId: cellA, symbol: "005930", bar: barInterval(NINE, "D"), close: 71_000 });
  expect(store().hovered).toBeNull();

  store().point("005930", bar, 71_000, cellA);
  expect(store().pointedCellId).toBe(cellA);
  store().clear();
  expect(store().pointedCellId).toBeNull();
});
