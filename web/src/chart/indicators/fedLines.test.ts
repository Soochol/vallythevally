import { describe, expect, it } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import { type FedPoints, fedLine, followFedLine } from "./fedLines";

const bar = (t: number): Bar => ({ t, o: 1, h: 1, l: 1, c: 1, v: 1 });
const source = (times: readonly number[], values: Readonly<Record<number, number>>, liveT: number | null = null): FedPoints => ({
  bars: times.map(bar),
  at: (t) => (values[t] === undefined ? null : { t, v: values[t] }),
  liveT,
});

describe("받은 값으로 그리는 지표 선", () => {
  it("값이 없는 봉에서 끊고, 봉보다 앞선 실시간 값은 끝에 잇는다", () => {
    expect(fedLine(source([1, 2, 3, 4], { 1: 10, 3: 30, 4: 40, 5: 50 }, 5))).toEqual([{ t: 1, v: 10 }, { t: 3, v: 30, break: true }, { t: 4, v: 40 }, { t: 5, v: 50 }]);
  });

  it("봉이 없어도 실시간 값 하나를 보인다", () => {
    expect(fedLine(source([], { 5: 50 }, 5))).toEqual([{ t: 5, v: 50 }]);
  });

  it.each([
    ["마지막 값이 바뀌면", [1, 2, 3], { 1: 10, 2: 20, 3: 30 }, [1, 2, 3], { 1: 10, 2: 20, 3: 31 }, 3, null, 1],
    ["앞선 봉부터 바뀌면", [1, 2, 3], { 1: 10, 2: 20, 3: 30 }, [1, 2, 3], { 1: 10, 2: 21, 3: 31 }, 2, null, 2],
    ["새 봉이 붙으면", [1, 2], { 1: 10, 2: 20 }, [1, 2, 3], { 1: 10, 2: 20, 3: 30 }, 3, null, 1],
    ["빈 봉 뒤에 새 봉이 붙으면", [1, 2], { 1: 10 }, [1, 2, 3], { 1: 10, 3: 30 }, 3, null, 1],
    ["봉보다 앞선 실시간 값이 오면", [1, 2], { 1: 10, 2: 20 }, [1, 2], { 1: 10, 2: 20, 3: 30 }, 3, 3, 1],
  ] as const)("%s 바뀐 점만 고치고 다시 만든 선과 같다", (_, oldTimes, oldValues, times, values, from, liveT, updates) => {
    const next = source(times, values, liveT);
    const { points, draws } = followFedLine(fedLine(source(oldTimes, oldValues)), next, from);
    expect(points).toEqual(fedLine(next));
    expect(draws.map((draw) => draw.op)).toEqual(Array.from({ length: updates }, () => "update"));
  });

  it.each([
    ["값이 사라지면", { 1: 10, 2: 20, 3: 30 }, { 1: 10, 2: 20 }, 3],
    ["빈 봉에 값이 들어오면", { 1: 10, 3: 30 }, { 1: 10, 2: 20, 3: 30 }, 2],
  ] as const)("%s 선 전체를 다시 그린다", (_, oldValues, values, from) => {
    const next = source([1, 2, 3], values);
    const { points, draws } = followFedLine(fedLine(source([1, 2, 3], oldValues)), next, from);
    expect(points).toEqual(fedLine(next));
    expect(draws).toEqual([{ op: "set", points }]);
  });
});
