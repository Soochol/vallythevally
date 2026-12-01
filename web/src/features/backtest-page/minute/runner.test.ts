import { describe, expect, it } from "vitest";
import type { FromRunner, MinuteBars, ToRunner } from "./protocol";
import { createMinuteRunner, type RunnerWorker } from "./runner";

class FakeWorker implements RunnerWorker {
  sent: ToRunner[] = [];
  terminated = false;
  onmessage: ((e: MessageEvent<FromRunner>) => void) | null = null;
  onerror: ((e: ErrorEvent) => void) | null = null;
  postMessage(msg: ToRunner) {
    this.sent.push(msg);
  }
  answer(msg: FromRunner) {
    this.onmessage?.({ data: msg } as MessageEvent<FromRunner>);
  }
  terminate() {
    this.terminated = true;
  }
}

const bars: MinuteBars = { code: "000010", t: new Float64Array([1]), o: new Float64Array([1]), h: new Float64Array([1]), l: new Float64Array([1]), c: new Float64Array([1]), v: new Float64Array([1]), vi: new Float64Array() };

describe("분봉 실행기 클라이언트", () => {
  it("가장 마지막 요청만 결과를 받고 앞의 요청은 밀렸다고 알린다", async () => {
    const worker = new FakeWorker();
    const runner = createMinuteRunner(() => worker);
    const first = runner.run("a", [], [bars]);
    const second = runner.run("b", [{ id: 0, value: 3 }], [bars]);
    expect(worker.sent.map((m) => [m.id, m.source])).toEqual([[1, "a"], [2, "b"]]);
    await expect(first).resolves.toEqual({ kind: "superseded" });
    worker.answer({ type: "done", id: 1, run: { kind: "failed", message: "늦음" }, elapsedMs: 1 });
    worker.answer({ type: "done", id: 2, run: { kind: "done", result: { name: "분", elapsedMs: 0 } }, elapsedMs: 42 });
    await expect(second).resolves.toMatchObject({ kind: "done", result: { name: "분", elapsedMs: 42 } });
  });

  it("검사 오류와 실행 실패를 그대로 돌려주고 워커가 죽으면 이후 요청도 실패로 답한다", async () => {
    const worker = new FakeWorker();
    const runner = createMinuteRunner(() => worker);
    const invalid = runner.run("import os", [], [bars]);
    worker.answer({ type: "done", id: 1, run: { kind: "invalid", diagnostics: [{ line: 1, col: 1, endLine: 1, endCol: 10, category: "blocked", message: "막힘" }] }, elapsedMs: 0 });
    await expect(invalid).resolves.toMatchObject({ kind: "invalid", diagnostics: [{ category: "blocked" }] });
    const pending = runner.run("x", [], [bars]);
    worker.answer({ type: "fatal", message: "시작 실패" });
    await expect(pending).resolves.toEqual({ kind: "failed", message: "시작 실패" });
    await expect(runner.run("y", [], [bars])).resolves.toEqual({ kind: "failed", message: "시작 실패" });
    runner.dispose();
    expect(worker.terminated).toBe(true);
  });
});
