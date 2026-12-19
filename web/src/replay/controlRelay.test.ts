import { describe, expect, it } from "vitest";
import { relayControl } from "./controlRelay";
import type { ReplayEngineControlState } from "./replayEngine";

const MODE = { kind: "time", speed: 10, skipIdleMs: null } as const;
const at = (activeSecond: number, playing = true): ReplayEngineControlState => ({ playing, buffering: false, mode: MODE, activeSecond, loadedSpanCount: 1 });

function fakeEngine(initial: ReplayEngineControlState) {
  const listeners = new Set<(control: ReplayEngineControlState) => void>();
  return {
    emit: (control: ReplayEngineControlState) => listeners.forEach((listener) => listener(control)),
    subscribeControl: (listener: (control: ReplayEngineControlState) => void) => {
      listeners.add(listener);
      listener(initial);
      return () => void listeners.delete(listener);
    },
  };
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 5));

describe("relayControl", () => {
  it("재생 중 초만 바뀌면 프레임 밖에서 마지막 초를 한 번 전한다", async () => {
    const engine = fakeEngine(at(1));
    const seen: number[] = [];
    relayControl(engine, (control) => seen.push(control.activeSecond));
    engine.emit(at(2));
    engine.emit(at(3));
    expect(seen).toEqual([1]);
    await nextTask();
    expect(seen).toEqual([1, 3]);
  });

  it("멈춤은 바로 전하고 밀린 초가 뒤늦게 덮지 않는다", async () => {
    const engine = fakeEngine(at(1));
    const seen: ReplayEngineControlState[] = [];
    relayControl(engine, (control) => seen.push(control));
    engine.emit(at(2));
    engine.emit(at(2, false));
    expect(seen.at(-1)).toEqual(at(2, false));
    await nextTask();
    expect(seen).toEqual([at(1), at(2, false)]);
  });

  it("재생 중 seekSeq가 바뀌면 밀리지 않고 바로 전한다", async () => {
    const engine = fakeEngine({ ...at(1), seekSeq: 1 });
    const seen: ReplayEngineControlState[] = [];
    relayControl(engine, (control) => seen.push(control));
    engine.emit({ ...at(2), seekSeq: 1 });
    engine.emit({ ...at(10), seekSeq: 2 });
    expect(seen).toEqual([{ ...at(1), seekSeq: 1 }, { ...at(10), seekSeq: 2 }]);
    await nextTask();
    expect(seen).toEqual([{ ...at(1), seekSeq: 1 }, { ...at(10), seekSeq: 2 }]);
  });

  it("구독을 끊으면 밀린 초를 전하지 않는다", async () => {
    const engine = fakeEngine(at(1));
    const seen: number[] = [];
    const stop = relayControl(engine, (control) => seen.push(control.activeSecond));
    engine.emit(at(2));
    stop();
    await nextTask();
    expect(seen).toEqual([1]);
  });
});
