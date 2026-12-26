import { expect, test, vi } from "vitest";
import type { Bar } from "../../api/generated/Bar";
import { createHub, type WorkerLike } from "./client";
import { applyToPoints, changesOnlyTail, DrawQueue, pointAtTime } from "./drawQueue";
import type { FromWorker, ToWorker } from "./protocol";
import { syncHistoryOp, syncOp } from "./sync";

const b = (t: number, c = 10): Bar => ({ t, o: 10, h: 10, l: 10, c, v: 1 });

test("커밋한 확정 봉보다 늦은 꼬리 변경은 preview·confirm, 나머지는 다시 만든다", () => {
  const a = b(60);
  const cur = b(120);
  const prev = [a, cur];
  const moved = b(120, 11);
  expect(syncOp(prev, [a, moved], moved, "live", 60)).toBe("preview");
  expect(syncOp(prev, [a, moved], moved, "confirmed", 60)).toBe("confirm");
  const next = b(180);
  expect(syncOp(prev, [a, cur, next], next, "live", 60)).toBe("preview");
  const sameAsConfirmed = b(60, 9);
  expect(syncOp([a], [sameAsConfirmed], sameAsConfirmed, "live", 60)).toBe("create");
  expect(syncOp([a], [sameAsConfirmed], sameAsConfirmed, "confirmed", 60)).toBe("create");
  const replaced = b(180);
  expect(syncOp(prev, [a, replaced], replaced, "live", 60)).toBe("create");
  expect(syncOp(prev, [b(0), a, cur], cur, "live", 60)).toBe("create");
  expect(syncOp([], [cur], cur, "live", null)).toBe("preview");
});

test("syncHistoryOp는 배열을 합치지 않고도 syncOp와 같은 꼬리 판정을 내린다", () => {
  const a = b(60);
  const cur = b(120);
  const prev = [a, cur];
  const moved = b(120, 11);
  expect(syncHistoryOp(prev, { bars: [a], current: moved, nextBefore: null }, moved, "live", 60)).toBe("preview");
  expect(syncHistoryOp(prev, { bars: [a, moved], current: null, nextBefore: null }, moved, "confirmed", 60)).toBe("confirm");
  const next = b(180);
  expect(syncHistoryOp(prev, { bars: [a, cur], current: next, nextBefore: null }, next, "live", 60)).toBe("preview");
  const sameAsConfirmed = b(60, 9);
  expect(syncHistoryOp([a], { bars: [sameAsConfirmed], current: null, nextBefore: null }, sameAsConfirmed, "live", 60)).toBe("create");
  const replaced = b(180);
  expect(syncHistoryOp(prev, { bars: [a], current: replaced, nextBefore: null }, replaced, "live", 60)).toBe("create");
  expect(syncHistoryOp(prev, { bars: [b(0), a], current: cur, nextBefore: null }, cur, "live", 60)).toBe("create");
  expect(syncHistoryOp([], { bars: [], current: cur, nextBefore: null }, cur, "live", null)).toBe("preview");
});

test("그리기 큐는 시리즈마다 점 시각별로 하나씩 남기고, set은 앞뒤의 update와 함께 다시 그리기 하나가 된다", () => {
  const q = new DrawQueue<string>();
  q.push("s", { op: "update", point: { t: 60, v: 1 } });
  q.push("s", { op: "update", point: { t: 60, v: 2 } });
  q.push("s", { op: "update", point: { t: 120, v: 3 } });
  q.push("s", { op: "none" });
  expect(q.drain()).toEqual([["s", [{ t: 60, v: 2 }, { t: 120, v: 3 }]]]);
  q.push("s", { op: "update", point: { t: 60, v: 1 } });
  q.push("s", { op: "set", points: [{ t: 0, v: 0 }] });
  q.push("s", { op: "update", point: { t: 60, v: 4 } });
  q.push("u", { op: "update", point: { t: 60, v: 5 } });
  expect(q.drain()).toEqual([["s", "redraw"], ["u", [{ t: 60, v: 5 }]]]);
  q.push("s", { op: "update", point: { t: 60, v: 1 } });
  q.forget("s");
  expect(q.size).toBe(0);
});

test("점 사본은 차트와 같은 규칙으로 바뀌고, 시각으로 찾는다", () => {
  const pts = applyToPoints([{ t: 0, v: 0 }, { t: 60, v: 1 }], { op: "update", point: { t: 60, v: 2 } });
  applyToPoints(pts, { op: "update", point: { t: 120, v: 3 } });
  applyToPoints(pts, { op: "update", point: { t: 30, v: 9 } });
  expect(pts).toEqual([{ t: 0, v: 0 }, { t: 60, v: 2 }, { t: 120, v: 3 }]);
  expect(pointAtTime(pts, 60)?.v).toBe(2);
  expect(pointAtTime(pts, 61)).toBeUndefined();
});

function fakeWorker() {
  const sent: ToWorker[] = [];
  const w: WorkerLike = { postMessage: (m) => sent.push(m), onmessage: null, onerror: null };
  const reply = (m: FromWorker) => w.onmessage?.({ data: m } as MessageEvent<FromWorker>);
  return { w, sent, reply };
}

test("워커는 첫 계산 요청이 갈 때 하나 만들고 drop만으로는 만들지 않으며, 응답은 그 칸에만 간다", () => {
  const f = fakeWorker();
  const make = vi.fn(() => f.w);
  const open = createHub(make);
  const one = { message: vi.fn(), broken: vi.fn() };
  const two = { message: vi.fn(), broken: vi.fn() };
  const p1 = open(one);
  const p2 = open(two);
  p1.post({ type: "drop", chart: p1.chart, ids: "all" });
  expect(make).not.toHaveBeenCalled();
  p1.warm?.();
  expect(make).toHaveBeenCalledOnce();
  p1.post({ type: "bar", chart: p1.chart, kind: "confirm", bar: [1, 1, 1, 1, 1, 1, 1] });
  p2.post({ type: "bar", chart: p2.chart, kind: "confirm", bar: [1, 1, 1, 1, 1, 1, 1] });
  expect(make).toHaveBeenCalledOnce();
  f.reply({ type: "tail", chart: p2.chart, results: [] });
  expect(two.message).toHaveBeenCalledOnce();
  expect(one.message).not.toHaveBeenCalled();
  p2.close();
  expect(f.sent.at(-1)).toEqual({ type: "drop", chart: p2.chart, ids: "all" });
  f.reply({ type: "tail", chart: p2.chart, results: [] });
  expect(two.message).toHaveBeenCalledOnce();
});

test("wasm init 실패나 워커 오류면 모든 칸이 계산 오류를 알고, 그 뒤로는 보내지 않는다", async () => {
  const f = fakeWorker();
  const open = createHub(() => f.w);
  const one = { message: vi.fn(), broken: vi.fn() };
  const p1 = open(one);
  p1.post({ type: "bar", chart: p1.chart, kind: "confirm", bar: [1, 1, 1, 1, 1, 1, 1] });
  f.reply({ type: "fatal", message: "init 실패" });
  expect(one.broken).toHaveBeenCalledWith("init 실패");
  f.w.onerror?.({ message: "또" } as ErrorEvent);
  expect(one.broken).toHaveBeenCalledOnce();
  const sent = f.sent.length;
  p1.post({ type: "drop", chart: p1.chart, ids: "all" });
  expect(f.sent).toHaveLength(sent);
  const late = { message: vi.fn(), broken: vi.fn() };
  open(late);
  await Promise.resolve();
  expect(late.broken).toHaveBeenCalledWith("init 실패");
});

test("워커를 만들지 못해도 칸은 계산 오류만 한 번 받는다", async () => {
  const open = createHub(() => {
    throw new Error("Worker 없음");
  });
  const one = { message: vi.fn(), broken: vi.fn() };
  const p = open(one);
  expect(() => p.post({ type: "bar", chart: p.chart, kind: "confirm", bar: [1, 1, 1, 1, 1, 1, 1] })).not.toThrow();
  await Promise.resolve();
  expect(one.broken).toHaveBeenCalledOnce();
  expect(one.broken).toHaveBeenCalledWith("Worker 없음");
});

test("B10: 워커가 한 번 깨진 뒤 다음 create 요청에서는 한 번 다시 띄워 복구하고 연속 실패는 횟수로 막는다", async () => {
  const emptyCols = {
    t: new Float64Array(0),
    o: new Float64Array(0),
    h: new Float64Array(0),
    l: new Float64Array(0),
    c: new Float64Array(0),
    v: new Float64Array(0),
    value: new Float64Array(0),
  };
  const first = fakeWorker();
  const second = fakeWorker();
  const third = fakeWorker();
  const workers = [first.w, second.w, third.w];
  const make = vi.fn(() => workers.shift()!);
  const open = createHub(make);
  const c1 = { message: vi.fn(), broken: vi.fn() };
  const p1 = open(c1);
  p1.post({ type: "create", chart: p1.chart, gen: 1, period: "1m", cols: emptyCols, current: null, engines: [] });
  first.reply({ type: "fatal", message: "일시적 실패" });
  expect(c1.broken).toHaveBeenCalledWith("일시적 실패");

  const c2 = { message: vi.fn(), broken: vi.fn() };
  const p2 = open(c2);
  p2.post({ type: "create", chart: p2.chart, gen: 1, period: "1m", cols: emptyCols, current: null, engines: [] });
  expect(make).toHaveBeenCalledTimes(2);
  expect(second.sent).toHaveLength(1);
  expect(p1.recover?.()).toBe(true);

  second.reply({ type: "created", chart: p2.chart, results: [] });
  expect(c2.message).toHaveBeenCalledOnce();

  second.reply({ type: "fatal", message: "두 번째 실패" });
  p2.post({ type: "create", chart: p2.chart, gen: 2, period: "1m", cols: emptyCols, current: null, engines: [] });
  expect(make).toHaveBeenCalledTimes(3);

  third.reply({ type: "fatal", message: "연속 실패" });
  p2.post({ type: "create", chart: p2.chart, gen: 3, period: "1m", cols: emptyCols, current: null, engines: [] });
  expect(make).toHaveBeenCalledTimes(3);
});

test("마지막 점이 바뀌거나 뒤에 점이 붙을 때만 꼬리 변경으로 본다", () => {
  const prev = [{ t: 60, v: 1 }, { t: 120, v: 2 }];
  expect(changesOnlyTail(prev, [{ t: 60, v: 1 }, { t: 120, v: 3 }])).toBe(true);
  expect(changesOnlyTail(prev, [{ t: 60, v: 1 }, { t: 120, v: 3 }, { t: 180, v: 4 }, { t: 240, v: 5 }])).toBe(true);
  expect(changesOnlyTail(prev, [{ t: 60, v: 9 }, { t: 120, v: 2 }])).toBe(false);
  expect(changesOnlyTail(prev, [{ t: 60, v: 1, break: true }, { t: 120, v: 2 }])).toBe(false);
  expect(changesOnlyTail(prev, [{ t: 60, v: 1 }, { t: 180, v: 2 }])).toBe(false);
  expect(changesOnlyTail(prev, [{ t: 60, v: 1 }])).toBe(false);
  expect(changesOnlyTail([], [{ t: 60, v: 1 }])).toBe(false);
});
