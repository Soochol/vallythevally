import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useServerCalendarStore } from "../../api/serverMode";
import { clearAfterHoursCache, readAfterHours, recordAfterHours } from "./afterHoursCache";

const at = (date: string, clock: string): number => Date.parse(`${date}T${clock}+09:00`) / 1000;

function memoryStorage() {
  const store = new Map<string, string>();
  const storage = {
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
  } satisfies Storage;
  return { store, storage };
}

describe("afterHoursCache", () => {
  let backing: ReturnType<typeof memoryStorage>;

  beforeEach(() => {
    backing = memoryStorage();
    vi.stubGlobal("localStorage", backing.storage);
    clearAfterHoursCache();
  });

  afterEach(() => {
    clearAfterHoursCache();
    useServerCalendarStore.setState({ closedDays: [], openOverrides: [], tradingHours: {} });
    vi.unstubAllGlobals();
  });

  it("종목마다 구간별 마지막 값을 두고 새로 읽어도 남는다", () => {
    const pre = { t: at("2026-11-18", "08:40:30"), askQty: 100, bidQty: 0 };
    const post = { t: at("2026-11-17", "15:59:10"), askQty: 7, bidQty: 9 };
    recordAfterHours("069500", pre);
    recordAfterHours("069500", post);
    clearMemoryOnly();
    expect(readAfterHours("069500", "pre")).toEqual(pre);
    expect(readAfterHours("069500", "post")).toEqual(post);
    expect(readAfterHours("005930", "pre")).toBeNull();
  });

  it("휴일 개장일이 주말이어도 그날 구간 안의 값은 저장된다", () => {
    const saturday = { t: at("2026-11-21", "08:36:00"), askQty: 4, bidQty: 5 };
    recordAfterHours("069500", saturday);
    clearMemoryOnly();
    expect(readAfterHours("069500", "pre")).toEqual(saturday);
  });

  it("더 이른 값으로 덮지 않고 0 대 0도 적는다", () => {
    recordAfterHours("069500", { t: at("2026-11-18", "08:40:30"), askQty: 100, bidQty: 5 });
    recordAfterHours("069500", { t: at("2026-11-18", "08:35:00"), askQty: 1, bidQty: 1 });
    expect(readAfterHours("069500", "pre")).toEqual({ t: at("2026-11-18", "08:40:30"), askQty: 100, bidQty: 5 });
    recordAfterHours("069500", { t: at("2026-11-18", "08:40:50"), askQty: 0, bidQty: 0 });
    expect(readAfterHours("069500", "pre")).toEqual({ t: at("2026-11-18", "08:40:50"), askQty: 0, bidQty: 0 });
  });

  it("같은 초에 잔량이 다른 값이 오면 나중에 받은 값이 새로 읽어도 남는다", () => {
    const t = at("2026-11-18", "08:40:30");
    recordAfterHours("069500", { t, askQty: 100, bidQty: 5 });
    recordAfterHours("069500", { t, askQty: 90, bidQty: 6 });
    clearMemoryOnly();
    expect(readAfterHours("069500", "pre")).toEqual({ t, askQty: 90, bidQty: 6 });
  });

  it("다른 탭이 더 늦은 값을 저장했으면 그 값이 남는다", () => {
    recordAfterHours("069500", { t: at("2026-11-18", "08:36:00"), askQty: 1, bidQty: 1 });
    const later = { t: at("2026-11-18", "08:40:30"), askQty: 100, bidQty: 5 };
    backing.store.set("tikk.afterHours.v1", JSON.stringify({ "069500": { pre: later } }));
    recordAfterHours("069500", { t: at("2026-11-18", "08:38:00"), askQty: 2, bidQty: 2 });
    clearMemoryOnly();
    expect(readAfterHours("069500", "pre")).toEqual(later);
  });

  it("시간외 구간 밖 시각은 적지 않는다", () => {
    recordAfterHours("069500", { t: at("2026-11-18", "10:00:00"), askQty: 1, bidQty: 1 });
    expect(readAfterHours("069500", "pre")).toBeNull();
    expect(backing.store.size).toBe(0);
  });

  it("저장된 값이 깨졌거나 구간과 맞지 않으면 버린다", () => {
    backing.store.set("tikk.afterHours.v1", JSON.stringify({
      "069500": { pre: { t: at("2026-11-18", "10:00:00"), askQty: 1, bidQty: 1 }, post: { t: at("2026-11-18", "15:40:00"), askQty: -1, bidQty: 1 } },
      "005930": { pre: { t: at("2026-11-18", "08:35:00"), askQty: "1", bidQty: 1 } },
    }));
    expect(readAfterHours("069500", "pre")).toBeNull();
    expect(readAfterHours("069500", "post")).toBeNull();
    expect(readAfterHours("005930", "pre")).toBeNull();
    backing.store.set("tikk.afterHours.v1", "not json");
    clearMemoryOnly();
    expect(readAfterHours("069500", "pre")).toBeNull();
  });

  it("다른 탭이 저장한 값을 덮지 않고 종목·구간마다 더 늦은 값으로 합쳐 쓴다", () => {
    recordAfterHours("069500", { t: at("2026-11-18", "08:36:00"), askQty: 1, bidQty: 1 });
    backing.store.set("tikk.afterHours.v1", JSON.stringify({
      "069500": { pre: { t: at("2026-11-18", "08:40:30"), askQty: 100, bidQty: 5 } },
      "005930": { post: { t: at("2026-11-17", "15:59:10"), askQty: 7, bidQty: 9 } },
    }));
    recordAfterHours("069500", { t: at("2026-11-18", "15:45:00"), askQty: 3, bidQty: 4 });
    const written = JSON.parse(backing.store.get("tikk.afterHours.v1")!);
    expect(Object.keys(written).sort()).toEqual(["005930", "069500"]);
    expect(written["069500"].pre).toEqual({ t: at("2026-11-18", "08:40:30"), askQty: 100, bidQty: 5 });
    expect(written["069500"].post).toEqual({ t: at("2026-11-18", "15:45:00"), askQty: 3, bidQty: 4 });
    expect(readAfterHours("005930", "post")).toEqual({ t: at("2026-11-17", "15:59:10"), askQty: 7, bidQty: 9 });
  });

  it("종목 수가 상한을 넘으면 가장 오래 안 쓴 종목부터 버린다", () => {
    for (let index = 0; index < 70; index++) {
      recordAfterHours(String(100_000 + index), { t: at("2026-11-18", "08:35:00"), askQty: index, bidQty: 0 });
    }
    expect(readAfterHours("100000", "pre")).toBeNull();
    expect(readAfterHours("100069", "pre")).not.toBeNull();
    expect(Object.keys(JSON.parse(backing.store.get("tikk.afterHours.v1")!))).toHaveLength(64);
  });

  it("개장 지연일(수능) 시각의 잔량을 저장하고 tradingHours가 늦게 로드돼도 복원한다", () => {
    const csatHours = { "20261119": { openMinute: 600, closeMinute: 990 } };
    const pre = { t: at("2026-11-19", "09:35:00"), askQty: 250, bidQty: 10 };
    const post = { t: at("2026-11-19", "16:59:58"), askQty: 800, bidQty: 90 };
    recordAfterHours("069500", pre, csatHours);
    recordAfterHours("069500", post, csatHours);
    clearMemoryOnly();

    expect(readAfterHours("069500", "pre", {})).toBeNull();
    expect(readAfterHours("069500", "post", {})).toBeNull();

    expect(readAfterHours("069500", "pre", csatHours)).toEqual(pre);
    expect(readAfterHours("069500", "post", csatHours)).toEqual(post);
  });

  it("tradingHours 로드 전 다른 종목을 기록해도 저장된 개장 지연일(수능) 항목을 지우지 않는다", () => {
    const csatHours = { "20261119": { openMinute: 600, closeMinute: 990 } };
    const csatPost = { t: at("2026-11-19", "16:59:58"), askQty: 800, bidQty: 90 };
    const otherPre = { t: at("2026-11-18", "08:35:00"), askQty: 50, bidQty: 20 };
    recordAfterHours("069500", csatPost, csatHours);
    clearMemoryOnly();

    recordAfterHours("005930", otherPre, {});

    expect(readAfterHours("069500", "post", {})).toBeNull();
    expect(readAfterHours("069500", "post", csatHours)).toEqual(csatPost);
    expect(readAfterHours("005930", "pre", {})).toEqual(otherPre);

    clearMemoryOnly();
    expect(readAfterHours("069500", "post", csatHours)).toEqual(csatPost);
  });

  function clearMemoryOnly() {
    const saved = new Map(backing.store);
    clearAfterHoursCache();
    for (const [key, value] of saved) backing.store.set(key, value);
  }
});
