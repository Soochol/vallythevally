import { describe, expect, test } from "vitest";
import type { BarsQuery } from "../../api/bars";
import type { BarsPage } from "../../api/generated/BarsPage";
import {
  MINUTE_SEED_DEFER_MS,
  MINUTE_SEED_MAX_DEFER_MS,
  MINUTE_SEED_REUSE_MS,
  MINUTE_SEED_SPACING_MS,
  PERIOD_SEED_REUSE_MS,
  sharingSeeds,
} from "./pastBars";

const NOW = 1_794_182_400_000;
const bar = { t: NOW / 1000, o: 100, h: 110, l: 95, c: 105, v: 7 };
const page = (period: BarsQuery["period"], asOf?: number): BarsPage => ({ symbol: "005930", venue: "combined", period, bars: [], current: bar, nextBefore: null, seq: null, ...(asOf === undefined ? {} : { asOf }) });
const main = (period: BarsQuery["period"], symbol = "005930"): BarsQuery => ({ symbol, venue: "combined", period });
const seedOf = (period: BarsQuery["period"], symbol = "005930"): BarsQuery => ({ ...main(period, symbol), limit: 1 });
const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

function rig() {
  let now = NOW;
  const timers: { at: number; run: () => void; live: boolean }[] = [];
  const fetched: { query: BarsQuery; at: number }[] = [];
  const sharing = sharingSeeds(
    (query) => {
      fetched.push({ query, at: now - NOW });
      return Promise.resolve(page(query.period));
    },
    {
      now: () => now,
      setTimer: (run, ms) => {
        const timer = { at: now + ms, run, live: true };
        timers.push(timer);
        return timer;
      },
      clearTimer: (handle) => {
        if (handle) (handle as { live: boolean }).live = false;
      },
    },
  );
  const advance = async (ms: number) => {
    const until = now + ms;
    await flush();
    for (;;) {
      const next = timers.filter((timer) => timer.live && timer.at <= until).sort((a, b) => a.at - b.at)[0];
      if (!next) break;
      next.live = false;
      now = next.at;
      next.run();
      await flush();
    }
    now = until;
  };
  return { sharing, fetched, advance, timers };
}

describe("본 적재 응답으로 씨앗 대신하기", () => {
  test("같은 봉 열의 본 적재가 있으면 씨앗을 서버에 묻지 않고, asOf가 없으면 본 적재를 보낸 때로 채운다", async () => {
    const { sharing, fetched, advance } = rig();
    sharing.note(main("1m"), Promise.resolve(page("1m")));
    sharing.note(main("D"), Promise.resolve(page("D", NOW / 1000 - 5)));
    await advance(500);
    await expect(sharing.past(seedOf("1m"))).resolves.toMatchObject({ current: bar, asOf: NOW / 1000 });
    await expect(sharing.past(seedOf("D"))).resolves.toMatchObject({ current: bar, asOf: NOW / 1000 - 5 });
    expect(fetched).toEqual([]);
  });

  test("씨앗을 청한 같은 순간 뒤따라 시작한 본 적재도 함께 쓰고, 아직 오는 중인 응답은 오래 걸려도 기다린다", async () => {
    const { sharing, fetched, advance } = rig();
    let arrive: (value: BarsPage) => void = () => {};
    const seed = sharing.past(seedOf("D"));
    sharing.note(main("D"), new Promise<BarsPage>((resolve) => (arrive = resolve)));
    await advance(PERIOD_SEED_REUSE_MS * 2);
    const late = sharing.past(seedOf("D"));
    await flush();
    arrive(page("D"));
    await expect(seed).resolves.toMatchObject({ current: bar });
    await expect(late).resolves.toMatchObject({ current: bar });
    expect(fetched).toEqual([]);
  });

  test("본 적재가 오래됐거나 다른 봉 열이면 씨앗을 새로 묻는다", async () => {
    const { sharing, fetched, advance } = rig();
    sharing.note(main("1m"), Promise.resolve(page("1m")));
    sharing.note(main("D"), Promise.resolve(page("D")));
    sharing.note(main("5m", "000660"), Promise.resolve(page("5m")));
    await advance(MINUTE_SEED_REUSE_MS + 1);
    const minute = sharing.past(seedOf("1m"));
    await advance(MINUTE_SEED_DEFER_MS);
    await minute;
    await sharing.past(seedOf("D"));
    expect(fetched.map((item) => item.query.period)).toEqual(["1m"]);
    await advance(PERIOD_SEED_REUSE_MS);
    await sharing.past(seedOf("D"));
    await sharing.past(seedOf("W", "000660"));
    expect(fetched.map((item) => item.query.period)).toEqual(["1m", "D", "W"]);
  });

  test("본 적재가 실패하면 씨앗을 스스로 묻는다", async () => {
    const { sharing, fetched } = rig();
    let fail: (reason: Error) => void = () => {};
    sharing.note(main("D"), new Promise<BarsPage>((_resolve, reject) => (fail = reject)));
    const seed = sharing.past(seedOf("D"));
    await flush();
    fail(new Error("down"));
    await expect(seed).resolves.toMatchObject({ current: bar });
    expect(fetched).toHaveLength(1);
  });

  test("씨앗이 아닌 요청은 그대로 묻는다", async () => {
    const { sharing, fetched } = rig();
    sharing.note(main("1m"), Promise.resolve(page("1m")));
    await sharing.past(main("1m"));
    await sharing.past({ ...seedOf("1m"), before: NOW / 1000 });
    expect(fetched).toHaveLength(2);
  });
});

describe("본 적재가 없는 1분 씨앗 미루기", () => {
  test("열 때 몰리지 않게 미룬 뒤 간격을 두고 묻고, 미룸에는 상한이 있다", async () => {
    const { sharing, fetched, advance } = rig();
    const symbols = Array.from({ length: 20 }, (_, i) => String(100_000 + i));
    const seeds = symbols.map((symbol) => sharing.past(seedOf("1m", symbol)));
    await advance(MINUTE_SEED_DEFER_MS - 1);
    expect(fetched).toEqual([]);
    await advance(MINUTE_SEED_MAX_DEFER_MS);
    await Promise.all(seeds);
    expect(fetched.slice(0, 3).map((item) => item.at)).toEqual([0, 1, 2].map((i) => MINUTE_SEED_DEFER_MS + i * MINUTE_SEED_SPACING_MS));
    expect(Math.max(...fetched.map((item) => item.at))).toBe(MINUTE_SEED_MAX_DEFER_MS);
    expect(fetched).toHaveLength(20);
  });

  test("미루는 사이에 칸이 닫히면 묻지 않고 타이머를 치운다", async () => {
    const { sharing, fetched, advance, timers } = rig();
    const abort = new AbortController();
    const seed = sharing.past(seedOf("1m"), abort.signal);
    await flush();
    abort.abort(new Error("closed"));
    await expect(seed).rejects.toThrow("closed");
    await advance(MINUTE_SEED_MAX_DEFER_MS);
    expect(fetched).toEqual([]);
    expect(timers.every((timer) => !timer.live)).toBe(true);
  });

  test("정규장 본 적재와 전체 본 적재의 씨앗 캐시를 분리한다", async () => {
    const { sharing, fetched } = rig();
    sharing.note({ ...main("D"), regularHours: true }, Promise.resolve(page("D")));
    await sharing.past(seedOf("D"));
    expect(fetched).toHaveLength(1);
    expect(fetched[0]!.query.regularHours).toBeUndefined();
    await sharing.past({ ...seedOf("D"), regularHours: true });
    expect(fetched).toHaveLength(1);
  });
});
