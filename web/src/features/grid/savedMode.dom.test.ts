// @vitest-environment happy-dom
import type { IPriceLine, ISeriesApi, SeriesType, Time } from "lightweight-charts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import type { BarsPage } from "../../api/generated/BarsPage";
import { useOutageStore } from "../status/outageStore";
import { type SavedModeClock, type SavedModeHost, SavedMode } from "./savedMode";
import type { ChartSource } from "./savedSource";

const bar = (t: number, c: number): Bar => ({ t, o: c, h: c, l: c, c, v: 1 }) as Bar;
const page = (source?: string): BarsPage => ({ bars: [bar(1, 100)], current: null, nextBefore: null, ...(source ? { source } : {}) }) as unknown as BarsPage;

interface Rig {
  mode: SavedMode;
  sources: (ChartSource | null)[];
  replaced: number;
  probes: number;
  answer: { value: BarsPage | Error };
  lines: { price: number }[];
  advance(seconds: number): Promise<void>;
  serve(value: string | undefined): Promise<void>;
}

function rig(random = 0.5): Rig {
  let now = 1_000_000;
  const timers = new Map<number, { at: number; run: () => void }>();
  let nextId = 1;
  const clock: SavedModeClock = {
    setTimer: (run, ms) => {
      const id = nextId++;
      timers.set(id, { at: now + ms / 1000, run });
      return id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (handle) => void timers.delete(handle as unknown as number),
    random: () => random,
    now: () => now,
    hidden: () => false,
  };
  const lines: { price: number }[] = [];
  const series = {
    createPriceLine: (options: { price: number }) => {
      const line = { price: options.price };
      lines.push(line);
      return { applyOptions: (next: { price: number }) => void (line.price = next.price), line } as unknown as IPriceLine;
    },
    removePriceLine: () => void lines.pop(),
  } as unknown as ISeriesApi<SeriesType, Time>;
  const container = document.createElement("div");
  const out: Rig = { sources: [], replaced: 0, probes: 0, answer: { value: page("saved") }, lines, mode: undefined as never, advance: async () => {}, serve: async () => {} };
  const host: SavedModeHost = {
    container,
    series: () => series,
    bars: () => [bar(1, 100)],
    coordinateOf: () => 40,
    axisHeight: () => 20,
    lineColor: () => "#888",
    probe: async () => {
      out.probes += 1;
      if (out.answer.value instanceof Error) throw out.answer.value;
      return out.answer.value;
    },
    replace: () => void (out.replaced += 1),
    onSource: (source) => out.sources.push(source),
  };
  out.mode = new SavedMode(host, clock);
  out.advance = async (seconds) => {
    now += seconds;
    for (const [id, timer] of [...timers]) {
      if (timer.at > now) continue;
      timers.delete(id);
      timer.run();
    }
    await Promise.resolve();
    await Promise.resolve();
  };
  out.serve = async (value) => {
    const fetch = out.mode.observe(async () => page(value));
    await fetch({ symbol: "005930", venue: null, period: "D" } as never, new AbortController().signal);
  };
  return out;
}

beforeEach(() => {
  useOutageStore.setState({ outage: null, recoveries: 0 });
});

afterEach(() => vi.restoreAllMocks());

describe("SavedMode", () => {
  it("저장 자료가 오면 종가선을 그리고 배지를 알린다", async () => {
    const r = rig();
    await r.serve("saved");
    r.mode.sync();
    expect(r.mode.active).toBe(true);
    expect(r.lines).toEqual([{ price: 100 }]);
    expect(r.sources.at(-1)?.origin).toBe("saved");
  });

  it("키움 자료는 종가선과 배지를 만들지 않는다", async () => {
    const r = rig();
    await r.serve(undefined);
    r.mode.sync();
    expect(r.mode.active).toBe(false);
    expect(r.lines).toEqual([]);
    expect(r.sources).toEqual([]);
  });

  it("점검 중에는 30초 뒤 다시 확인하고 아직 저장 자료면 더 늦춰 다시 확인한다", async () => {
    const r = rig();
    await r.serve("saved");
    await r.advance(29);
    expect(r.probes).toBe(0);
    await r.advance(2);
    expect(r.probes).toBe(1);
    await r.advance(59);
    expect(r.probes).toBe(1);
    await r.advance(2);
    expect(r.probes).toBe(2);
    expect(r.replaced).toBe(0);
  });

  it("확인에서 키움 자료가 오면 한 번만 교체를 요청한다", async () => {
    const r = rig();
    await r.serve("saved");
    r.answer.value = page();
    await r.advance(31);
    expect(r.replaced).toBe(1);
    await r.advance(600);
    expect(r.replaced).toBe(1);
  });

  it("교체가 끝나면 점검 표시를 거두고 확인을 멈춘다", async () => {
    const r = rig();
    await r.serve("saved");
    r.answer.value = page();
    await r.advance(31);
    expect(r.mode.consumeReplace()).toBe(true);
    await r.serve(undefined);
    expect(r.mode.active).toBe(false);
    expect(r.sources.at(-1)).toBeNull();
    const probes = r.probes;
    await r.advance(600);
    expect(r.probes).toBe(probes);
  });

  it("확인이 실패하면 계속 간격을 두고 다시 시도한다", async () => {
    const r = rig();
    await r.serve("saved");
    r.answer.value = new Error("503");
    await r.advance(31);
    expect(r.probes).toBe(1);
    await r.advance(61);
    expect(r.probes).toBe(2);
  });

  it("복구 신호를 받으면 0~20초 안에 한 번 확인한다", async () => {
    const r = rig(0.5);
    await r.serve("saved");
    useOutageStore.getState().noteRecovery();
    await r.advance(9);
    expect(r.probes).toBe(0);
    await r.advance(2);
    expect(r.probes).toBe(1);
  });

  it("교체가 실패하면 확인을 다시 이어 간다", async () => {
    const r = rig();
    await r.serve("saved");
    r.answer.value = page();
    await r.advance(31);
    expect(r.mode.replaceFailed()).toBe(true);
    expect(r.mode.replaceFailed()).toBe(false);
    r.answer.value = page("saved");
    await r.advance(70);
    expect(r.probes).toBeGreaterThan(1);
  });

  it("과거 쪽이 저장 자료이면 가장 오래된 출처로 저장 자료 배지를 보인다", async () => {
    const r = rig();
    await r.serve(undefined);
    const older = r.mode.observe(async () => page("saved"));
    await older({ symbol: "005930", venue: null, period: "D", before: 1 } as never, new AbortController().signal);
    expect(r.mode.active).toBe(true);
  });

  it("종료하면 타이머와 표시를 모두 걷는다", async () => {
    const r = rig();
    await r.serve("saved");
    r.mode.sync();
    r.mode.dispose();
    await r.advance(600);
    expect(r.probes).toBe(0);
    expect(r.lines).toEqual([]);
  });
});

describe("SavedMode 보조 시세", () => {
  it("보조 시세 봉은 배지만 알리고 종가선과 현재 봉 제거는 하지 않는다", async () => {
    const r = rig();
    await r.serve("kis");
    r.mode.sync();
    expect(r.mode.active).toBe(false);
    expect(r.lines).toEqual([]);
    expect(r.sources.at(-1)).toMatchObject({ origin: "kis", saved: null });
  });

  it("보조 시세인 동안 주 시세 복구를 확인하고 돌아오면 봉을 바꾸고 배지를 거둔다", async () => {
    const r = rig();
    await r.serve("kis");
    r.answer.value = page("kis");
    await r.advance(40);
    expect(r.probes).toBe(1);
    expect(r.replaced).toBe(0);
    r.answer.value = page();
    await r.advance(120);
    expect(r.replaced).toBe(1);
    await r.serve(undefined);
    expect(r.sources.at(-1)).toBeNull();
  });

  it("저장 자료가 보조 시세보다 우선해 보인다", async () => {
    const r = rig();
    await r.serve("kis");
    await r.serve("saved");
    expect(r.sources.at(-1)?.origin).toBe("saved");
  });
});
