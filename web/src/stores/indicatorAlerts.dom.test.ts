// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWebLocks } from "../test/fakeWebLocks";
import { CLAIM_KEPT_MS, claimIndicatorHits, followIndicatorAlertsInOtherTabs, HIDDEN_TAB_WAIT_MS, INDICATOR_ALERTS_STORAGE_KEY, markIndicatorRingsSeen, parseIndicatorAlerts, takeUnannouncedRings, useIndicatorAlertsStore, VISIBLE_INDICATOR_ALERTS_LOCK, type NamedIndicatorHit } from "./indicatorAlerts";
import { addPriceAlert, claimRing, usePriceAlertsStore } from "./priceAlerts";

const NOW = Date.parse("2026-12-24T10:00:00+09:00");
const hit = (t: number, patch: Partial<NamedIndicatorHit> = {}): NamedIndicatorHit => ({ symbol: "005930", name: "삼성전자", period: "1m", indicator: "golden", label: "골든", t, ...patch });
const rang = () => takeUnannouncedRings().length;
let web = fakeWebLocks();

const hide = () => vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");

describe("지표 알림 저장", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: NOW });
    web = fakeWebLocks();
    vi.spyOn(navigator, "locks", "get").mockReturnValue(web.locks);
    localStorage.clear();
    usePriceAlertsStore.setState({ alerts: [] });
    takeUnannouncedRings();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("같은 종목·주기·지표·알림 이름·봉은 한 번만 울리고, 하나라도 다르면 따로 울린다", async () => {
    await claimIndicatorHits([hit(1), hit(1)]);
    await claimIndicatorHits([hit(1, { name: "이름만 다름" })]);
    expect(rang()).toBe(1);
    await claimIndicatorHits([hit(2), hit(1, { symbol: "000660" }), hit(1, { period: "D" }), hit(1, { indicator: "other" }), hit(1, { label: "데드" })]);
    expect(rang()).toBe(5);
  });

  it("목록에서 밀려난 알림도 다시 울리지 않는다", async () => {
    await claimIndicatorHits(Array.from({ length: 60 }, (_, t) => hit(t)));
    expect(useIndicatorAlertsStore.getState().rings).toHaveLength(50);
    takeUnannouncedRings();
    await claimIndicatorHits(Array.from({ length: 60 }, (_, t) => hit(t)));
    expect(rang()).toBe(0);
  });

  it("차지한 열쇠는 정해 둔 시간이 지나면 버린다", async () => {
    await claimIndicatorHits([hit(1)]);
    vi.advanceTimersByTime(CLAIM_KEPT_MS);
    await claimIndicatorHits([hit(2)]);
    expect(parseIndicatorAlerts(localStorage.getItem(INDICATOR_ALERTS_STORAGE_KEY)).claims).toHaveLength(1);
  });

  it.each(["{", "[1,2]", "null", "{\"rings\":[{\"id\":1},7],\"claims\":[[],\"x\",{}]}", "{\"rings\":{},\"claims\":5}"])("망가진 저장값 %s 에서도 울린다", async (stored) => {
    localStorage.setItem(INDICATOR_ALERTS_STORAGE_KEY, stored);
    await claimIndicatorHits([hit(1)]);
    expect(rang()).toBe(1);
    expect(useIndicatorAlertsStore.getState().rings).toHaveLength(1);
  });

  it("저장하지 못해도 울리고 이 탭에서 다시 울리지 않는다", async () => {
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => { throw new DOMException("full", "QuotaExceededError"); } });
    vi.resetModules();
    const full = await import("./indicatorAlerts");
    await full.claimIndicatorHits([hit(1)]);
    await full.claimIndicatorHits([hit(1)]);
    expect(full.takeUnannouncedRings()).toHaveLength(1);
  });

  it("저장 공간이 차면 받은 알림과 오래된 차지 열쇠를 줄여 저장해 다른 탭이 다시 울리지 않는다", async () => {
    const old = NOW - 60 * 60_000;
    const seeded = JSON.stringify({
      rings: Array.from({ length: 50 }, (_, i) => ({ id: `ring-${i}`, symbol: "005930", name: "삼성전자", period: "1m", label: "골든", atMs: old, seen: true })),
      claims: Array.from({ length: 500 }, (_, i) => [`claim-${i}`, old]),
    });
    const values = new Map([[INDICATOR_ALERTS_STORAGE_KEY, seeded]]);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (value.length > seeded.length) throw new DOMException("full", "QuotaExceededError");
        values.set(key, value);
      },
    });
    const openTab = async () => {
      vi.resetModules();
      return import("./indicatorAlerts");
    };
    const first = await openTab();
    const second = await openTab();
    await first.claimIndicatorHits([hit(1)]);
    await second.claimIndicatorHits([hit(1)]);
    expect(first.takeUnannouncedRings()).toHaveLength(1);
    expect(second.takeUnannouncedRings()).toEqual([]);
    expect(first.useIndicatorAlertsStore.getState().rings[0]).toMatchObject({ label: "골든", seen: false });
  });

  it("새로 고쳐도 받은 알림과 읽음이 남는다", async () => {
    await claimIndicatorHits([hit(1)]);
    markIndicatorRingsSeen();
    vi.resetModules();
    const reloaded = await import("./indicatorAlerts");
    expect(reloaded.useIndicatorAlertsStore.getState().rings).toMatchObject([{ label: "골든", seen: true }]);
    await reloaded.claimIndicatorHits([hit(1)]);
    expect(reloaded.takeUnannouncedRings()).toEqual([]);
  });

  it("다른 탭이 저장한 알림을 따라 보이되 다시 알리지는 않는다", () => {
    const stop = followIndicatorAlertsInOtherTabs();
    localStorage.setItem(INDICATOR_ALERTS_STORAGE_KEY, JSON.stringify({ rings: [{ id: "x", symbol: "005930", name: "삼성전자", period: "1m", label: "골든", atMs: NOW, seen: false }], claims: [] }));
    window.dispatchEvent(new StorageEvent("storage", { key: INDICATOR_ALERTS_STORAGE_KEY }));
    expect(useIndicatorAlertsStore.getState().rings).toHaveLength(1);
    expect(rang()).toBe(0);
    stop();
  });

  it("보이는 탭이 없으면 뒤에 있는 탭이 기다리지 않고 울린다", async () => {
    hide();
    await claimIndicatorHits([hit(1)]);
    expect(rang()).toBe(1);
  });

  it("보이는 탭이 있으면 뒤에 있는 탭은 그 탭에 먼저 맡기고, 그 탭이 못 차지하면 울린다", async () => {
    let leave = () => {};
    void navigator.locks.request(VISIBLE_INDICATOR_ALERTS_LOCK, { mode: "shared" }, () => new Promise<void>((resolve) => { leave = resolve; }));
    hide();
    const hidden = claimIndicatorHits([hit(1)]);
    await vi.advanceTimersByTimeAsync(HIDDEN_TAB_WAIT_MS - 1);
    expect(rang()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    await hidden;
    expect(rang()).toBe(1);
    leave();
  });

  it("지표 알림이 실패해도 가격 알림은 울린다", async () => {
    web.refuse("vally.indicatorAlerts.claim");
    addPriceAlert({ code: "005930", name: "삼성전자", price: 70_700, last: 70_100 });
    await expect(claimIndicatorHits([hit(1)])).rejects.toThrow("refused");
    expect(await claimRing(usePriceAlertsStore.getState().alerts[0]!.id, { atMs: NOW + 1_000, price: 70_800 })).not.toBeNull();
  });

  it("가격 알림이 실패해도 지표 알림은 울린다", async () => {
    web.refuse("vally.priceAlerts.claim");
    addPriceAlert({ code: "005930", name: "삼성전자", price: 70_700, last: 70_100 });
    await expect(claimRing(usePriceAlertsStore.getState().alerts[0]!.id, { atMs: NOW + 1_000, price: 70_800 })).rejects.toThrow("refused");
    await claimIndicatorHits([hit(1)]);
    expect(rang()).toBe(1);
  });
});
