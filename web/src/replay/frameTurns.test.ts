import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { cancelFrameTurn, type FrameTurn, requestFrameTurn } from "./frameTurns";

let frames: Map<number, FrameRequestCallback>;
let nextId: number;

function paint(now: number): void {
  const due = [...frames.values()];
  frames.clear();
  for (const callback of due) callback(now);
}

function loop(name: string, served: string[], sharing: number[] = []): FrameTurn {
  const turn: FrameTurn = (now, sharers) => {
    served.push(`${name}@${now}`);
    sharing.push(sharers);
    requestFrameTurn(turn);
  };
  return turn;
}

beforeEach(() => {
  frames = new Map();
  nextId = 0;
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    nextId += 1;
    frames.set(nextId, callback);
    return nextId;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => frames.delete(id));
});

afterEach(() => vi.unstubAllGlobals());

test("재생이 하나면 모든 프레임을 쓴다", () => {
  const served: string[] = [];
  const a = loop("a", served);
  requestFrameTurn(a);
  [1, 2, 3].forEach(paint);
  expect(served).toEqual(["a@1", "a@2", "a@3"]);
  cancelFrameTurn(a);
  expect(frames.size).toBe(0);
});

test("재생이 둘이면 한 프레임에 하나씩 번갈아 갱신한다", () => {
  const served: string[] = [];
  const sharing: number[] = [];
  const a = loop("a", served, sharing);
  const b = loop("b", served, sharing);
  requestFrameTurn(a);
  requestFrameTurn(b);
  [1, 2, 3, 4].forEach(paint);
  expect(served).toEqual(["a@1", "b@2", "a@3", "b@4"]);
  expect(sharing).toEqual([2, 2, 2, 2]);
  cancelFrameTurn(a);
  cancelFrameTurn(b);
});

test("하나를 멈추면 남은 재생이 모든 프레임을 다시 쓴다", () => {
  const served: string[] = [];
  const a = loop("a", served);
  const b = loop("b", served);
  requestFrameTurn(a);
  requestFrameTurn(b);
  paint(1);
  cancelFrameTurn(a);
  [2, 3].forEach(paint);
  expect(served).toEqual(["a@1", "b@2", "b@3"]);
  cancelFrameTurn(b);
  expect(frames.size).toBe(0);
});
