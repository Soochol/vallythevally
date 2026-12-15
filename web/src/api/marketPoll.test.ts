// @vitest-environment happy-dom
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useServerModeStore } from "./serverMode";
import { heatmapBoardQuery, HEATMAP_BOARD_REFRESH_MS } from "../session/heatmapBoard";
import { marketIndexQuery, MARKET_REFRESH_MS } from "../session/marketOverview";

const HOUR_MS = 3_600_000;
const kst = (iso: string): number => Date.parse(`${iso}+09:00`);

beforeEach(() => {
  vi.useFakeTimers();
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
});

afterEach(() => {
  vi.useRealTimers();
  useServerModeStore.setState({ kind: "local", marketClosedToday: null });
});

async function requestsDuring(startIso: string, durationMs: number, options: (queryFn: () => Promise<unknown>) => ConstructorParameters<typeof QueryObserver>[1]): Promise<number> {
  vi.setSystemTime(kst(startIso));
  const queryFn = vi.fn(async () => ({}));
  const client = new QueryClient();
  const observer = new QueryObserver(client, options(queryFn) as never);
  const unsubscribe = observer.subscribe(() => {});
  await vi.advanceTimersByTimeAsync(durationMs);
  unsubscribe();
  client.clear();
  return queryFn.mock.calls.length;
}

const market = (queryFn: () => Promise<unknown>) => ({ ...marketIndexQuery("KOSPI" as never), queryFn }) as ConstructorParameters<typeof QueryObserver>[1];
const board = (queryFn: () => Promise<unknown>) => ({ ...heatmapBoardQuery("combined" as never, "custom" as never), queryFn }) as ConstructorParameters<typeof QueryObserver>[1];
const publicBoard = (queryFn: () => Promise<unknown>) => ({ ...heatmapBoardQuery("combined" as never, "custom" as never, true), queryFn }) as ConstructorParameters<typeof QueryObserver>[1];

test("시장 개요 카드: 평일 낮 12시간은 그대로 분당 한 번, 밤 12시간은 다음 08:00에 한 번만 받는다", async () => {
  expect(await requestsDuring("2026-11-27T08:00:00", 12 * HOUR_MS, market)).toBe(1 + (12 * HOUR_MS) / MARKET_REFRESH_MS);
  expect(await requestsDuring("2026-11-27T21:00:00", 12 * HOUR_MS, market)).toBe(1 + 1 + 60);
});

test("시장 개요 카드: 마감 후 여유(20~21시)에는 계속 받고 21시부터 멈춘다", async () => {
  expect(await requestsDuring("2026-11-27T20:00:00", 1 * HOUR_MS, market)).toBe(1 + 60);
  expect(await requestsDuring("2026-11-27T21:00:00", 1 * HOUR_MS, market)).toBe(1);
});

test("히트맵 보드: 평일 낮 12시간은 30초마다, 밤 12시간은 다음 08:00에 한 번만 받는다", async () => {
  expect(await requestsDuring("2026-11-27T08:00:00", 12 * HOUR_MS, board)).toBe(1 + (12 * HOUR_MS) / HEATMAP_BOARD_REFRESH_MS);
  expect(await requestsDuring("2026-11-27T21:00:00", 12 * HOUR_MS, board)).toBe(1 + 1 + 120);
});

test("공개 모드 히트맵 보드: 평일 낮 12시간 동안 처음 한 번만 받고 다시 폴링하지 않는다", async () => {
  expect(await requestsDuring("2026-11-27T08:00:00", 12 * HOUR_MS, publicBoard)).toBe(1);
  useServerModeStore.setState({ kind: "public", marketClosedToday: null });
  expect(await requestsDuring("2026-11-27T08:00:00", 12 * HOUR_MS, board)).toBe(1);
});

test("21:00부터 다음 날 07:59까지 11시간 가까이 받는 횟수는 예전 고정 주기 660건에서 1건으로 줄어든다", async () => {
  const nightMs = 11 * HOUR_MS - 60_000;
  const before = 1 + Math.floor(nightMs / MARKET_REFRESH_MS);
  const after = await requestsDuring("2026-11-27T21:00:00", nightMs, market);
  expect(before).toBe(660);
  expect(after).toBe(1);
});
