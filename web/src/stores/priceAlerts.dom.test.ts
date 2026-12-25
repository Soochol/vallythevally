// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addPriceAlert, claimRing, followPriceAlertsInOtherTabs, isUnseen, markAlertsSeen, MAX_WAITING_ALERTS, movePriceAlert, parsePriceAlerts, PRICE_ALERTS_STORAGE_KEY, usePriceAlertsStore } from "./priceAlerts";

const samsung = { code: "005930", name: "삼성전자" } as const;
const NOW = Date.parse("2026-12-24T10:00:00+09:00");
const only = () => usePriceAlertsStore.getState().alerts[0]!;

describe("가격 알림 저장", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    localStorage.clear();
    usePriceAlertsStore.setState({ alerts: [] });
  });
  afterEach(() => vi.useRealTimers());

  it("현재가보다 높으면 위로, 낮으면 아래로 기다린다", () => {
    expect(addPriceAlert({ ...samsung, price: 70_700, last: 70_100 })).toBeNull();
    expect(addPriceAlert({ ...samsung, price: 69_500, last: 70_100 })).toBeNull();
    expect(usePriceAlertsStore.getState().alerts.map((alert) => alert.side)).toEqual(["up", "down"]);
    expect(parsePriceAlerts(localStorage.getItem(PRICE_ALERTS_STORAGE_KEY))).toHaveLength(2);
  });

  it("현재가와 같은 가격, 이미 건 가격, 한도를 넘는 알림은 받지 않는다", () => {
    expect(addPriceAlert({ ...samsung, price: 70_100, last: 70_100 })).toBe("same-price");
    addPriceAlert({ ...samsung, price: 70_700, last: 70_100 });
    expect(addPriceAlert({ ...samsung, price: 70_700, last: 70_100 })).toBe("already");
    for (let i = 1; i < MAX_WAITING_ALERTS; i++) addPriceAlert({ ...samsung, price: 80_000 + i * 100, last: 70_100 });
    expect(addPriceAlert({ ...samsung, price: 99_000, last: 70_100 })).toBe("full");
  });

  it("한 번 울리면 다시 울리지 않고, 다시 걸면 기다린다", async () => {
    addPriceAlert({ ...samsung, price: 70_700, last: 70_100 });
    const { id } = only();
    expect(await claimRing(id, { atMs: NOW + 1_000, price: 70_800 })).toMatchObject({ id, ring: { price: 70_800, seen: false } });
    expect(await claimRing(id, { atMs: NOW + 2_000, price: 70_900 })).toBeNull();
    expect(isUnseen(only())).toBe(true);
    markAlertsSeen();
    expect(isUnseen(only())).toBe(false);
    movePriceAlert(id, 70_700, 71_000);
    expect(only()).toMatchObject({ side: "down", ring: null });
  });

  it("걸기 전에 난 체결로는 울리지 않는다", async () => {
    addPriceAlert({ ...samsung, price: 70_700, last: 70_100 });
    expect(await claimRing(only().id, { atMs: NOW - 1_000, price: 70_800 })).toBeNull();
  });

  it("건 것과 같은 초에 난 체결로도 울린다", async () => {
    vi.setSystemTime(NOW + 700);
    addPriceAlert({ ...samsung, price: 70_700, last: 70_100 });
    expect(await claimRing(only().id, { atMs: NOW, price: 70_800 })).not.toBeNull();
  });

  it("저장하지 못하면 걸지 않고 알린다", () => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new DOMException("full", "QuotaExceededError"); } });
    expect(addPriceAlert({ ...samsung, price: 70_700, last: 70_100 })).toBe("not-saved");
    expect(usePriceAlertsStore.getState().alerts).toEqual([]);
    vi.unstubAllGlobals();
    expect(addPriceAlert({ ...samsung, price: 70_700, last: 70_100 })).toBeNull();
  });

  it("다른 탭에서 바꾼 알림을 따라간다", () => {
    const stop = followPriceAlertsInOtherTabs();
    addPriceAlert({ ...samsung, price: 70_700, last: 70_100 });
    localStorage.setItem(PRICE_ALERTS_STORAGE_KEY, "[]");
    window.dispatchEvent(new StorageEvent("storage", { key: PRICE_ALERTS_STORAGE_KEY }));
    expect(usePriceAlertsStore.getState().alerts).toEqual([]);
    stop();
  });

  it("망가진 저장값은 비운다", () => {
    expect(parsePriceAlerts("{")).toEqual([]);
    expect(parsePriceAlerts(JSON.stringify([{ id: "a", price: "x" }]))).toEqual([]);
  });
});
