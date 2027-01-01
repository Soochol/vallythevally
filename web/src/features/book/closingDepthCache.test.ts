import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BookView } from "./bookModel";
import { WEEKDAY_CALENDAR } from "../../lib/tradingCalendar";
import { clearClosingDepthCache, flushClosingDepth, readClosingDepth, recordClosingDepth } from "./closingDepthCache";

const kst = (iso: string): number => Math.floor(Date.parse(`${iso}+09:00`) / 1000);

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    store,
    storage: {
      get length() {
        return store.size;
      },
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      key: (index: number) => Array.from(store.keys())[index] ?? null,
      removeItem: (key: string) => {
        store.delete(key);
      },
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
    } satisfies Storage,
  };
}

function sampleView(depthAt: number | undefined, askQty = 500, bidQty = 600): BookView {
  return {
    t: depthAt ?? null,
    asks: [{ price: 35_405, quantity: askQty, change: 20 }],
    bids: [{ price: 35_400, quantity: bidQty, change: -10 }],
    totalAsk: askQty,
    totalBid: bidQty,
    expected: { price: 35_400, qty: 100 },
    depthAt,
  };
}

describe("closingDepthCache", () => {
  beforeEach(() => {
    const { storage } = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    clearClosingDepthCache();
  });

  afterEach(() => {
    clearClosingDepthCache();
    vi.unstubAllGlobals();
  });

  it("기록한 마감 호가를 정규화해 다음 거래일 06:00 전까지 돌려준다", () => {
    const recordedAt = kst("2026-11-27T15:29:58");
    recordClosingDepth("069500", "combined", sampleView(recordedAt));

    const sameDay = readClosingDepth("069500", "combined", kst("2026-11-27T16:30:00"));
    expect(sameDay).toEqual({
      t: null,
      asks: [{ price: 35_405, quantity: 500, change: 0 }],
      bids: [{ price: 35_400, quantity: 600, change: 0 }],
      totalAsk: 500,
      totalBid: 600,
      expected: null,
      depthAt: recordedAt,
    });

    expect(readClosingDepth("069500", "combined", kst("2026-11-28T09:00:00"))?.depthAt).toBe(recordedAt);
    expect(readClosingDepth("069500", "combined", kst("2026-11-30T05:59:59"))?.depthAt).toBe(recordedAt);
    expect(readClosingDepth("069500", "combined", kst("2026-11-30T06:00:00"))).toBeNull();
  });

  it("거래소별로 마감 호가를 구분해 보관한다", () => {
    const recordedAt = kst("2026-11-27T15:29:58");
    recordClosingDepth("005930", "combined", sampleView(recordedAt, 500, 600));
    recordClosingDepth("005930", "krx", sampleView(recordedAt, 200, 300));

    expect(readClosingDepth("005930", "combined", kst("2026-11-27T16:30:00"))?.totalAsk).toBe(500);
    expect(readClosingDepth("005930", "krx", kst("2026-11-27T16:30:00"))?.totalAsk).toBe(200);
    expect(readClosingDepth("005930", "nxt", kst("2026-11-27T16:30:00"))).toBeNull();
  });

  it("같은 날 더 이른 depthAt으로는 덮어쓰지 않고 더 최신 depthAt만 반영한다", () => {
    const earlier = kst("2026-11-27T15:29:50");
    const later = kst("2026-11-27T15:29:59");
    recordClosingDepth("069500", "combined", sampleView(later, 900, 800));
    recordClosingDepth("069500", "combined", sampleView(earlier, 100, 100));

    const kept = readClosingDepth("069500", "combined", kst("2026-11-27T16:30:00"));
    expect(kept?.depthAt).toBe(later);
    expect(kept?.totalAsk).toBe(900);

    const newest = kst("2026-11-27T15:30:00");
    recordClosingDepth("069500", "combined", sampleView(newest, 1200, 1100));
    const updated = readClosingDepth("069500", "combined", kst("2026-11-27T16:30:00"));
    expect(updated?.depthAt).toBe(newest);
    expect(updated?.totalAsk).toBe(1200);
  });

  it("마감 호가 범위 밖이거나 잔량이 0이면 기록하지 않는다", () => {
    recordClosingDepth("069500", "combined", sampleView(undefined, 500, 600));
    recordClosingDepth("069500", "combined", sampleView(kst("2026-11-27T15:31:00"), 500, 600));
    recordClosingDepth("069500", "combined", sampleView(kst("2026-11-27T15:29:58"), 0, 0));

    expect(readClosingDepth("069500", "combined", kst("2026-11-27T16:30:00"))).toBeNull();
  });

  it("메모리 캐시가 비워져도 deviceStorage에서 같은 날 마감 호가를 복원한다", async () => {
    const { storage } = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    const recordedAt = kst("2026-11-27T15:29:58");
    recordClosingDepth("069500", "combined", sampleView(recordedAt, 700, 800));

    vi.resetModules();
    const reloaded = await import("./closingDepthCache");
    const restored = reloaded.readClosingDepth("069500", "combined", kst("2026-11-27T17:00:00"));
    expect(restored).toEqual({
      t: null,
      asks: [{ price: 35_405, quantity: 700, change: 0 }],
      bids: [{ price: 35_400, quantity: 800, change: 0 }],
      totalAsk: 700,
      totalBid: 800,
      expected: null,
      depthAt: recordedAt,
    });
    expect(reloaded.readClosingDepth("069500", "combined", kst("2026-11-30T10:00:00"))).toBeNull();
  });

  it("다른 날 기록을 쓰면 이전 날 항목을 저장소에서 비운다", () => {
    recordClosingDepth("069500", "combined", sampleView(kst("2026-11-27T15:29:58"), 500, 600));
    recordClosingDepth("122630", "combined", sampleView(kst("2026-11-30T15:29:58"), 300, 400));

    expect(readClosingDepth("069500", "combined", kst("2026-11-27T16:00:00"))).toBeNull();
    expect(readClosingDepth("122630", "combined", kst("2026-11-30T16:00:00"))?.totalAsk).toBe(300);
  });

  it("장중 짧은 간격과 같은 초 갱신은 저장소 쓰기를 건너뛰고 flushClosingDepth로 즉시 반영한다", async () => {
    const { storage } = createMemoryStorage();
    const setItem = vi.spyOn(storage, "setItem");
    vi.stubGlobal("localStorage", storage);
    clearClosingDepthCache();
    setItem.mockClear();

    recordClosingDepth("069500", "combined", sampleView(kst("2026-11-27T14:00:00"), 100, 100));
    recordClosingDepth("069500", "combined", sampleView(kst("2026-11-27T14:00:00"), 500, 500));
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(readClosingDepth("069500", "combined", kst("2026-11-27T16:00:00"))?.totalAsk).toBe(500);

    flushClosingDepth("069500", "combined");
    expect(setItem).toHaveBeenCalledTimes(2);

    vi.resetModules();
    const reloaded = await import("./closingDepthCache");
    expect(reloaded.readClosingDepth("069500", "combined", kst("2026-11-27T16:00:00"))?.totalAsk).toBe(500);
  });

  it("개장 지연일(수능 10:00~16:30)은 16:29~16:30 마감 호가를 저장·복원하고 16:31 이후는 버린다", async () => {
    const { storage } = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
    clearClosingDepthCache();
    const csatByDate = { "20261119": { openMinute: 600, closeMinute: 990 } };
    const at1630 = kst("2026-11-19T16:30:20");
    recordClosingDepth("069500", "combined", sampleView(at1630, 750, 850), csatByDate);
    recordClosingDepth("069500", "combined", sampleView(kst("2026-11-19T16:31:00"), 999, 999), csatByDate);

    expect(readClosingDepth("069500", "combined", kst("2026-11-19T17:00:00"), { ...WEEKDAY_CALENDAR, tradingHours: csatByDate })?.depthAt).toBe(at1630);
    expect(readClosingDepth("069500", "combined", kst("2026-11-19T17:00:00"), WEEKDAY_CALENDAR)).toBeNull();

    vi.resetModules();
    const reloaded = await import("./closingDepthCache");
    const restored = reloaded.readClosingDepth("069500", "combined", kst("2026-11-19T17:00:00"), { ...WEEKDAY_CALENDAR, tradingHours: csatByDate });
    expect(restored?.depthAt).toBe(at1630);
    expect(restored?.totalAsk).toBe(750);
  });
});
