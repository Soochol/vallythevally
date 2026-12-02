// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";

const answers: Array<(value: unknown) => void> = [];
vi.mock("../../api/backtest", () => ({
  runBacktest: () => new Promise((resolve) => answers.push(resolve)),
}));

import { useBacktestRun } from "./useBacktestRun";

beforeEach(() => installDomShims());
resetDomAfterEach();

const done = () => ({ kind: "done", cached: false, source: { params: [], strategy: null, period: null }, result: { generation: 1, trades: [] } });

test("같은 코드를 지금 다시 계산하는 동안에도 실행 대기로 본다", async () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => useBacktestRun("buy(when=close > open)\n"));
  expect(result.current.pending).toBe(true);
  await act(async () => vi.advanceTimersByTime(400));
  await act(async () => answers.shift()!(done()));
  expect(result.current.pending).toBe(false);
  act(() => result.current.runNow());
  await act(async () => vi.advanceTimersByTime(1));
  expect(result.current.phase).toBe("running");
  expect(result.current.pending).toBe(true);
  await act(async () => answers.shift()!(done()));
  expect(result.current.pending).toBe(false);
  vi.useRealTimers();
});
