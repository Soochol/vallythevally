// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addPriceAlert, armOnLeave, claimRing, followPriceAlertsInOtherTabs, isRung, isUnseen, markAlertsSeen, MAX_WAITING_ALERTS, movePriceAlert, parsePriceAlerts, PRICE_ALERTS_STORAGE_KEY, rearmPriceAlert, type RungAlert, usePriceAlertsStore } from "./priceAlerts";

const samsung = { code: "005930", name: "삼성전자" } as const;
const NOW = Date.parse("2026-12-24T10:00:00+09:00");
const only = () => usePriceAlertsStore.getState().alerts[0]!;

async function ringAt(price: number): Promise<RungAlert> {
  addPriceAlert({ ...samsung, price, last: price - 100 });
  const waiting = usePriceAlertsStore.getState().alerts.find((alert) => alert.price === price && !isRung(alert))!;
  return (await claimRing(waiting.id, { atMs: NOW + 1_000, price }))!;
}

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

  it("현재가가 알림 가격과 같을 때 다시 걸면 벗어난 체결에서 방향을 정한다", async () => {
    const rung = await ringAt(70_700);
    vi.setSystemTime(NOW + 5_000);
    expect(rearmPriceAlert(rung, 70_700)).toBeNull();
    expect(only()).toMatchObject({ leaving: true, ring: null });
    expect(parsePriceAlerts(localStorage.getItem(PRICE_ALERTS_STORAGE_KEY))[0]).toMatchObject({ leaving: true });
    expect(await claimRing(rung.id, { atMs: NOW + 6_000, price: 70_700 })).toBeNull();
    expect(armOnLeave(rung.id, { atMs: NOW + 4_000, price: 70_600 })).toBeNull();
    expect(armOnLeave(rung.id, { atMs: NOW + 6_000, price: 70_700 })).toBeNull();
    expect(armOnLeave(rung.id, { atMs: NOW + 7_000, price: 70_800 })).toMatchObject({ side: "down", leaving: false });
    expect(armOnLeave(rung.id, { atMs: NOW + 8_000, price: 70_600 })).toBeNull();
    expect(await claimRing(rung.id, { atMs: NOW + 9_000, price: 70_700 })).not.toBeNull();
  });

  it("이미 벗어난 가격에서 다시 걸면 바로 그 반대로 기다린다", async () => {
    const rung = await ringAt(70_700);
    expect(rearmPriceAlert(rung, 70_800)).toBeNull();
    expect(only()).toMatchObject({ side: "down", leaving: false, ring: null });
  });

  it("같은 가격에 기다리는 알림이 있거나 한도가 차면 다시 걸지 않는다", async () => {
    const rung = await ringAt(70_700);
    addPriceAlert({ ...samsung, price: 70_700, last: 70_100 });
    expect(rearmPriceAlert(rung, 70_800)).toBe("already");
    const other = await ringAt(70_900);
    for (let i = 1; i < MAX_WAITING_ALERTS; i++) addPriceAlert({ ...samsung, price: 80_000 + i * 100, last: 70_100 });
    expect(rearmPriceAlert(other, 70_800)).toBe("full");
    expect(usePriceAlertsStore.getState().alerts.filter(isRung)).toHaveLength(2);
  });

  it("저장하지 못하면 울린 채로 둔다", async () => {
    const rung = await ringAt(70_700);
    vi.stubGlobal("localStorage", { getItem: () => JSON.stringify([rung]), setItem: () => { throw new DOMException("full", "QuotaExceededError"); } });
    expect(rearmPriceAlert(rung, 70_800)).toBe("not-saved");
    expect(only()).toEqual(rung);
    vi.unstubAllGlobals();
    movePriceAlert(rung.id, 70_700, 70_800);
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
