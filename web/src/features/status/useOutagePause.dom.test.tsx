// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, test } from "vitest";
import { useOutageStore } from "./outageStore";
import { useOutagePausedInterval } from "./useOutagePause";

beforeEach(() => useOutageStore.setState({ outage: null, recoveries: 0 }));

test("시세 중단 표시가 떠 있는 동안에는 폴링 간격을 끄고, 걷히면 원래 간격으로 돌아온다", () => {
  const { result } = renderHook(() => useOutagePausedInterval(5_000));
  expect(result.current).toBe(5_000);
  act(() => useOutageStore.getState().reportOutage(1_800_000_000, null));
  expect(result.current).toBe(false);
  act(() => useOutageStore.getState().dismissOutage());
  expect(result.current).toBe(false);
  act(() => useOutageStore.getState().clearOutage());
  expect(result.current).toBe(5_000);
});
