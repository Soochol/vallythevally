// @vitest-environment happy-dom
import { focusManager, QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useServerModeStore } from "./serverMode";
import { heatmapBoardQuery, HEATMAP_BOARD_REFRESH_MS, PUBLIC_HEATMAP_BOARD_REFRESH_MS } from "../session/heatmapBoard";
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

function watchBoard(startIso: string, options = publicBoard) {
  vi.setSystemTime(kst(startIso));
  let served = 0;
  const queryFn = vi.fn(async () => ({ served: ++served }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });
  client.mount();
  const observer = new QueryObserver(client, options(queryFn) as never);
  const unsubscribe = observer.subscribe(() => {});
  return {
    queryFn,
    calls: () => queryFn.mock.calls.length,
    data: () => observer.getCurrentResult().data,
    close: () => {
      unsubscribe();
      client.unmount();
      client.clear();
    },
  };
}

async function setTabVisible(visible: boolean): Promise<void> {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => (visible ? "visible" : "hidden") });
  window.dispatchEvent(new Event("visibilitychange"));
  await vi.advanceTimersByTimeAsync(0);
}

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const advanceTo = (iso: string) => vi.advanceTimersByTimeAsync(kst(iso) - Date.now());

afterEach(async () => {
  await setTabVisible(true);
  focusManager.setFocused(undefined);
});

test("공개 모드 히트맵 보드는 장중에 5초마다 받는다", async () => {
  const watched = watchBoard("2026-11-27T10:00:00");
  await advance(60_000);
  expect(PUBLIC_HEATMAP_BOARD_REFRESH_MS).toBe(5_000);
  expect(watched.calls()).toBe(1 + 12);
  watched.close();
});

test("공개 모드 히트맵 보드는 20:00:30의 마감 시세까지 받고 20:02 뒤에는 다음 08:00까지 멈춘다", async () => {
  const watched = watchBoard("2026-11-27T20:00:00");
  await advance(30_000);
  expect(watched.calls()).toBe(1 + 6);
  await advanceTo("2026-11-27T20:02:05");
  const atEnd = watched.calls();
  expect(atEnd).toBe(1 + 24);
  await advanceTo("2026-11-28T07:59:59");
  expect(watched.calls()).toBe(atEnd);
  await advance(1_000);
  expect(watched.calls()).toBe(atEnd + 1);
  watched.close();
});

test("공개 모드 히트맵 보드는 휴장일에는 처음 한 번만 받는다", async () => {
  useServerModeStore.setState({ kind: "public", marketClosedToday: true });
  const watched = watchBoard("2026-11-27T10:00:00");
  await advance(HOUR_MS);
  expect(watched.calls()).toBe(1);
  await setTabVisible(false);
  await setTabVisible(true);
  expect(watched.calls()).toBe(1);
  watched.close();
});

test("가린 탭에서는 받지 않고 다시 보이면 바로 한 번 받은 뒤 5초마다 잇는다", async () => {
  const watched = watchBoard("2026-11-27T10:00:00");
  await advance(0);
  await setTabVisible(false);
  await advance(60_000);
  expect(watched.calls()).toBe(1);
  await setTabVisible(true);
  expect(watched.calls()).toBe(2);
  await advance(10_000);
  expect(watched.calls()).toBe(4);
  watched.close();
});

test.each([
  ["장중에 받고", "2026-11-27T19:59:00"],
  ["장 시작 전에 받고", "2026-11-27T07:30:00"],
])("%s 가린 사이 장이 끝났으면 보일 때 한 번만 받는다", async (_, startIso) => {
  const watched = watchBoard(startIso);
  await advance(0);
  await setTabVisible(false);
  await advanceTo("2026-11-27T21:00:00");
  const whileHidden = watched.calls();
  await setTabVisible(true);
  expect(watched.calls()).toBe(whileHidden + 1);
  await advance(HOUR_MS);
  await setTabVisible(false);
  await setTabVisible(true);
  expect(watched.calls()).toBe(whileHidden + 1);
  watched.close();
});

test("장이 끝난 뒤 받은 값은 탭이 다시 보여도 다시 받지 않는다", async () => {
  const watched = watchBoard("2026-11-27T21:00:00");
  await advance(0);
  await setTabVisible(false);
  await advance(60_000);
  await setTabVisible(true);
  expect(watched.calls()).toBe(1);
  watched.close();
});

test("다시 받기가 실패해도 받아 둔 값이 남고 다음 차례에 다시 받는다", async () => {
  const watched = watchBoard("2026-11-27T10:00:00");
  await advance(0);
  expect(watched.data()).toEqual({ served: 1 });
  watched.queryFn.mockRejectedValueOnce(new Error("끊김"));
  await advance(5_000);
  expect(watched.calls()).toBe(2);
  expect(watched.data()).toEqual({ served: 1 });
  await advance(5_000);
  expect(watched.calls()).toBe(3);
  expect(watched.data()).toEqual({ served: 2 });
  watched.close();
});

test("로컬 모드 히트맵 보드는 30초마다 받고 탭이 다시 보여도 곧바로 받지 않는다", async () => {
  const watched = watchBoard("2026-11-27T10:00:00", board);
  await advance(0);
  await setTabVisible(false);
  await advance(90_000);
  await setTabVisible(true);
  expect(watched.calls()).toBe(1);
  await advance(HEATMAP_BOARD_REFRESH_MS);
  expect(watched.calls()).toBe(2);
  watched.close();
});

test("21:00부터 다음 날 07:59까지 11시간 가까이 받는 횟수는 예전 고정 주기 660건에서 1건으로 줄어든다", async () => {
  const nightMs = 11 * HOUR_MS - 60_000;
  const before = 1 + Math.floor(nightMs / MARKET_REFRESH_MS);
  const after = await requestsDuring("2026-11-27T21:00:00", nightMs, market);
  expect(before).toBe(660);
  expect(after).toBe(1);
});
