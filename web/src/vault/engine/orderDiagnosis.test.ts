import { describe, expect, test } from "vitest";
import type { OrderDiagnosticRequest } from "../../api/generated/contract/OrderDiagnosticRequest";
import { DIAGNOSIS_ATTEMPTS, sendDiagnosis } from "./orderDiagnosis";

const REQUEST: OrderDiagnosticRequest = { idempotencyKey: "order-key-0000000001", diagnostic: { cause: { type: "many_candidates" }, elapsedMs: 10 } };

async function run(answers: boolean[]): Promise<number> {
  const sent: OrderDiagnosticRequest[] = [];
  const timers: (() => void)[] = [];
  sendDiagnosis({ audit: { diagnostic: async (request) => { sent.push(request); return answers[sent.length - 1] ?? false; } }, setTimer: (next) => timers.push(next) }, REQUEST);
  for (let step = 0; step < DIAGNOSIS_ATTEMPTS + 1; step += 1) {
    await Promise.resolve();
    await Promise.resolve();
    timers.shift()?.();
  }
  return sent.length;
}

describe("결과 모름 진단 보내기", () => {
  test("서버가 받으면 한 번만 보낸다", async () => {
    expect(await run([true])).toBe(1);
  });

  test("닿지 않으면 정해진 횟수까지만 다시 보낸다", async () => {
    expect(await run([false, true])).toBe(2);
    expect(await run([])).toBe(DIAGNOSIS_ATTEMPTS);
  });
});
