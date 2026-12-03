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

test("고친 뒤 기다리는 사이 수동으로 바꾸면 예약된 계산을 보내지 않는다", async () => {
  vi.useFakeTimers();
  answers.length = 0;
  const { rerender } = renderHook(({ source, auto }) => useBacktestRun(source, true, auto), { initialProps: { source: "buy(when=close > open)\n", auto: true } });
  rerender({ source: "buy(when=close > open)\nx = 1\n", auto: true });
  await act(async () => vi.advanceTimersByTime(100));
  rerender({ source: "buy(when=close > open)\nx = 1\n", auto: false });
  await act(async () => vi.advanceTimersByTime(1_000));
  expect(answers).toHaveLength(0);
  vi.useRealTimers();
});

test("취소한 뒤 코드를 고쳤다가 되돌려도 취소함이 되살아나지 않는다", async () => {
  vi.useFakeTimers();
  answers.length = 0;
  const first = "buy(when=close > open)\n";
  const { result, rerender } = renderHook(({ source }) => useBacktestRun(source, true, false), { initialProps: { source: first } });
  act(() => result.current.runNow());
  await act(async () => vi.advanceTimersByTime(1));
  act(() => result.current.cancel());
  expect(result.current.cancelled).toBe(true);
  rerender({ source: `${first}x = 1\n` });
  rerender({ source: first });
  expect(result.current.cancelled).toBe(false);
  vi.useRealTimers();
});
