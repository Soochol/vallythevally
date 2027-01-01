import { afterEach, describe, expect, it, vi } from "vitest";
import { untilIdle, watchCryptoWork } from "./untilIdle";

afterEach(() => void vi.restoreAllMocks());

const STEPS = 10;

function startStalledChain() {
  const done = { steps: 0 };
  void (async () => {
    for (let step = 0; step < STEPS; step += 1) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      const until = performance.now() + 10;
      while (performance.now() < until);
      done.steps += 1;
    }
  })();
  return done;
}

describe("untilIdle", () => {
  it("느린 일이 이어지면 고정 대기는 중간에 보고 untilIdle은 끝난 뒤에 본다", async () => {
    const afterFixedWait = startStalledChain();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(afterFixedWait.steps).toBeLessThan(STEPS);

    const afterIdle = startStalledChain();
    await untilIdle();
    expect(afterIdle.steps).toBe(STEPS);
  });

  it("이벤트 루프 밖의 일은 이름을 대면 끝날 때까지 기다린다", async () => {
    let working = true;
    let answered = false;
    setTimeout(() => {
      working = false;
      answered = true;
    }, 200);
    await untilIdle(() => working);
    expect(answered).toBe(true);
  });

  it("암호 연산은 끝날 때까지 하는 중으로 센다", async () => {
    const isWorking = watchCryptoWork();
    const digest = crypto.subtle.digest("SHA-256", new Uint8Array(8));
    expect(isWorking()).toBe(true);
    await digest;
    await Promise.resolve();
    expect(isWorking()).toBe(false);
  });
});
