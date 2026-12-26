// @vitest-environment happy-dom
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PULSE_MS } from "../../lib/motion";
import { useServerClock } from "../../api/serverClock";
import { resetDomAfterEach } from "../../test/domSetup";
import { type ConnectionTone, type ConnectionView, RECOVERY_SHOW_MS, WORSENED_PULSE_COUNT } from "../status/connectionView";
import { useConnectionMoments, useSecondsSince } from "./useConnectionMoments";

resetDomAfterEach();

beforeEach(() => {
  useServerClock.setState({ serverTimeOrigin: null });
  vi.useFakeTimers();
});

afterEach(() => vi.useRealTimers());

const view = (tone: ConnectionTone, text = "문장"): ConnectionView => ({ tone, text, brief: text, action: null, pulse: null, recovered: false });
const advance = (ms: number) => act(() => vi.advanceTimersByTime(ms));

test("처음 그려질 때는 맥동하지 않고 정상에서 경고로 나빠질 때 3회 맥동한 뒤 멈춘다", () => {
  const { result, rerender } = renderHook(({ base }) => useConnectionMoments(base), { initialProps: { base: view("amber") } });
  expect(result.current.pulse).toBeNull();

  rerender({ base: view("mint") });
  expect(result.current.pulse).toBeNull();

  rerender({ base: view("amber") });
  expect(result.current.pulse).toEqual({ count: WORSENED_PULSE_COUNT, key: 1 });

  advance(PULSE_MS * WORSENED_PULSE_COUNT);
  expect(result.current.pulse).toBeNull();
});

test("경고에서 위험으로 더 나빠지면 다시 맥동하고 키가 바뀐다", () => {
  const { result, rerender } = renderHook(({ base }) => useConnectionMoments(base), { initialProps: { base: view("mint") } });
  rerender({ base: view("amber") });
  const first = result.current.pulse?.key;
  rerender({ base: view("red") });
  expect(result.current.pulse?.key).toBe((first ?? 0) + 1);
});

test("끊겼다 돌아오면 끊김 시간과 함께 4초 복구를 알리고 거둔다", () => {
  const { result, rerender } = renderHook(({ base }) => useConnectionMoments(base), { initialProps: { base: view("mint", "실시간 연결됨") } });
  rerender({ base: view("amber", "서버에 다시 연결하는 중") });
  advance(12_000);
  rerender({ base: view("mint", "실시간 연결됨") });
  expect(result.current).toMatchObject({ recovered: true, text: "다시 연결됨 · 12초 끊김 메움", tone: "mint" });

  advance(RECOVERY_SHOW_MS);
  expect(result.current).toMatchObject({ recovered: false, text: "실시간 연결됨" });
});

test("연결되기 전에 시작한 경고는 복구 알림이 없다", () => {
  const { result, rerender } = renderHook(({ base }) => useConnectionMoments(base), { initialProps: { base: view("amber") } });
  rerender({ base: view("mint", "실시간 연결됨") });
  expect(result.current.recovered).toBe(false);
});

test("useSecondsSince는 켜져 있는 동안 1초마다 경과를 올리고 꺼지면 0이다", () => {
  const { result, rerender } = renderHook(({ active }) => useSecondsSince(active), { initialProps: { active: false } });
  expect(result.current).toBe(0);
  rerender({ active: true });
  advance(10_000);
  expect(Math.round(result.current)).toBe(10);
  rerender({ active: false });
  expect(result.current).toBe(0);
});

test("서버 시계 기준이 중간에 정해져도 끊김 경과 초가 PC 시계 차이만큼 뛰지 않는다", () => {
  vi.setSystemTime(new Date("2026-11-09T01:00:00Z"));
  const { result } = renderHook(() => useSecondsSince(true));
  advance(1000);
  const serverAheadByMs = 60_000;
  act(() => useServerClock.setState({ serverTimeOrigin: Date.now() + serverAheadByMs - performance.now() }));
  advance(1000);
  expect(Math.round(result.current)).toBe(2);
});

test("사용자가 연결을 끊었다 다시 연결하면 끊김 복구를 알리지 않는다", () => {
  const { result, rerender } = renderHook(({ base }) => useConnectionMoments(base), { initialProps: { base: view("mint", "실시간 연결됨") } });
  rerender({ base: view("gray", "시세에 연결하지 않았습니다") });
  advance(30 * 60_000);
  rerender({ base: view("mint", "실시간 연결됨") });
  expect(result.current.recovered).toBe(false);
  expect(result.current.pulse).toBeNull();
});

test("장애 중에 사용자가 연결을 끊었다 다시 연결해도 앞선 장애 시간을 복구로 알리지 않는다", () => {
  const { result, rerender } = renderHook(({ base }) => useConnectionMoments(base), { initialProps: { base: view("mint", "실시간 연결됨") } });
  rerender({ base: view("amber", "서버에 다시 연결하는 중") });
  advance(5_000);
  rerender({ base: view("gray", "시세에 연결하지 않았습니다") });
  advance(5_000);
  rerender({ base: view("mint", "실시간 연결됨") });
  expect(result.current.recovered).toBe(false);
});
