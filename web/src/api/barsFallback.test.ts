import { afterEach, describe, expect, test, vi } from "vitest";
import { useOutageStore } from "./outage/outageStore";
import { fetchBarsPage } from "./bars";

const userPage = { symbol: "005930", venue: "combined" as const, period: "D" as const, bars: [], current: null, nextBefore: null, seq: null };

afterEach(() => {
  useOutageStore.setState({ outage: null, recoveries: 0 });
  vi.unstubAllGlobals();
});

describe("점검 응답", () => {
  test("점검 응답은 점검 배너 상태를 남기고 봉이 오면 점검 상태를 지운다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: { code: "kiwoom_unavailable", message: "m", reason: "upstream_maintenance", retryAt: 1_900_000_000, manualActionRequired: false } }), { status: 503 })));
    await expect(fetchBarsPage({ symbol: "005930", venue: "combined", period: "D" })).rejects.toMatchObject({ code: "kiwoom_unavailable", reason: "upstream_maintenance" });
    expect(useOutageStore.getState().outage).toMatchObject({ retryAt: 1_900_000_000, dismissed: false });

    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(userPage), { status: 200 })));
    await fetchBarsPage({ symbol: "005930", venue: "combined", period: "D" });
    expect(useOutageStore.getState().outage).toBeNull();
  });
});

describe("저장 자료 응답", () => {
  const savedBody = { symbol: "005930", venue: "combined", period: "D", bars: [], current: { t: 1, o: 1, h: 1, l: 1, c: 1, v: 1 }, nextBefore: null, seq: null, source: "saved", closedThrough: "2026-12-04" };

  test("현재 봉을 비우고 점검 배너를 저장 자료 문구로 띄운다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(savedBody), { status: 200 })));
    const page = await fetchBarsPage({ symbol: "005930", venue: "combined", period: "D" });
    expect(page.current).toBeNull();
    expect(useOutageStore.getState().outage).toMatchObject({ saved: true, dismissed: false });
  });

  test("키움 자료가 돌아오면 점검 상태를 거두고 복구를 알린다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(savedBody), { status: 200 })));
    await fetchBarsPage({ symbol: "005930", venue: "combined", period: "D" });
    const before = useOutageStore.getState().recoveries;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ...savedBody, source: "kiwoom" }), { status: 200 })));
    const page = await fetchBarsPage({ symbol: "005930", venue: "combined", period: "D" });
    expect(page.current).not.toBeNull();
    expect(useOutageStore.getState().outage).toBeNull();
    expect(useOutageStore.getState().recoveries).toBe(before + 1);
  });

  test("모르는 출처 값은 키움 자료로 취급하지 않고 실시간이 아닌 자료로 다룬다", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ...savedBody, source: "future-origin" }), { status: 200 })));
    const page = await fetchBarsPage({ symbol: "005930", venue: "combined", period: "D" });
    expect(page.current).toBeNull();
    expect(useOutageStore.getState().outage).toMatchObject({ saved: true });
  });

  test("출처 필드가 없는 응답은 키움 자료다", async () => {
    const { source: _source, ...withoutSource } = savedBody;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(withoutSource), { status: 200 })));
    const page = await fetchBarsPage({ symbol: "005930", venue: "combined", period: "D" });
    expect(page.current).not.toBeNull();
    expect(useOutageStore.getState().outage).toBeNull();
  });
});
