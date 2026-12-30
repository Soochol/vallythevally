import { describe, expect, it, vi } from "vitest";
import type { FeedTrade } from "../../api/generated/FeedTrade";
import type { PriceAlert, RungAlert } from "../../stores/priceAlerts";
import { createAlertWatcher } from "./watcher";

const ARMED = 1_000_000;
const alert = (change: Partial<PriceAlert> = {}): PriceAlert => ({ id: "a", code: "005930", name: "삼성전자", price: 70_700, side: "up", armedAtMs: ARMED, leaving: false, ring: null, ...change });
const trade = (t: number, price: number): FeedTrade => ({ t, price, qty: 1, venue: null, strength: null });

function setUp() {
  const feeds = new Map<string, (trades: readonly FeedTrade[]) => void>();
  const stopped: string[] = [];
  const claimed = new Set<string>();
  const onRing = vi.fn();
  const watcher = createAlertWatcher({
    subscribeTrades: (code, onTrades) => {
      feeds.set(code, onTrades);
      return () => stopped.push(code);
    },
    armOnLeave: (id, left) => alert({ id, side: left.price > 70_700 ? "down" : "up", armedAtMs: left.atMs }),
    claim: async (id, ring) => {
      if (claimed.has(id)) return null;
      claimed.add(id);
      return { ...alert({ id }), ring: { ...ring, seen: false } } as RungAlert;
    },
    onRing,
  });
  return { feeds, stopped, onRing, watcher };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("가격 알림 지켜보기", () => {
  it("처음 닿은 체결 가격과 시각으로 한 번만 울린다", async () => {
    const { feeds, watcher, onRing } = setUp();
    watcher.sync([alert()]);
    feeds.get("005930")!([trade(1_001, 70_600), trade(1_002, 70_700), trade(1_003, 70_900)]);
    feeds.get("005930")!([trade(1_004, 71_000)]);
    await settle();
    expect(onRing).toHaveBeenCalledTimes(1);
    expect(onRing.mock.calls[0]![0].ring).toEqual({ atMs: 1_002_000, price: 70_700, seen: false });
  });

  it("걸기 전 체결이 이미 넘어 있어도 울리지 않는다", async () => {
    const { feeds, watcher, onRing } = setUp();
    watcher.sync([alert()]);
    feeds.get("005930")!([trade(900, 71_000), trade(1_001, 70_500)]);
    await settle();
    expect(onRing).not.toHaveBeenCalled();
  });

  it("아래로 기다리는 알림은 내려가야 울린다", async () => {
    const { feeds, watcher, onRing } = setUp();
    watcher.sync([alert({ side: "down", price: 69_500 })]);
    feeds.get("005930")!([trade(1_001, 69_600)]);
    await settle();
    expect(onRing).not.toHaveBeenCalled();
    feeds.get("005930")!([trade(1_002, 69_400)]);
    await settle();
    expect(onRing).toHaveBeenCalledTimes(1);
  });

  it("벗어나기를 기다리는 알림은 벗어난 뒤 다시 닿아야 울린다", async () => {
    const { feeds, watcher, onRing } = setUp();
    watcher.sync([alert({ leaving: true })]);
    feeds.get("005930")!([trade(1_001, 70_700)]);
    feeds.get("005930")!([trade(1_002, 70_800)]);
    await settle();
    expect(onRing).not.toHaveBeenCalled();
    feeds.get("005930")!([trade(1_003, 70_700)]);
    await settle();
    expect(onRing).toHaveBeenCalledTimes(1);
  });

  it("벗어남과 다시 닿음이 한 묶음으로 와도 울린다", async () => {
    const { feeds, watcher, onRing } = setUp();
    watcher.sync([alert({ leaving: true })]);
    feeds.get("005930")!([trade(1_001, 70_700), trade(1_002, 70_600), trade(1_003, 70_700)]);
    await settle();
    expect(onRing.mock.calls[0]![0].ring.atMs).toBe(1_003_000);
  });

  it("같은 종목은 한 번만 구독하고, 기다리는 알림이 없어지면 끊는다", () => {
    const { feeds, stopped, watcher } = setUp();
    watcher.sync([alert(), alert({ id: "b", price: 72_000 }), alert({ id: "c", code: "000660" })]);
    expect([...feeds.keys()]).toEqual(["005930", "000660"]);
    watcher.sync([alert({ ring: { atMs: 1, price: 1, seen: false } }), alert({ id: "c", code: "000660" })]);
    expect(stopped).toEqual(["005930"]);
    watcher.dispose();
    expect(stopped).toEqual(["005930", "000660"]);
  });
});
