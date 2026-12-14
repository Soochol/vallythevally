import { expect, test } from "./harness";

test("외부 HTTP 요청은 DNS 수준에서 차단되고 시나리오 실패 목록에 남는다", async ({ page, scenario }) => {
  await page.goto("/");
  const outcome = await page.evaluate(async () => {
    try {
      await fetch("https://example.com/leak");
      return "resolved";
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  });
  expect(outcome).not.toBe("resolved");
  await expect.poll(() => scenario.recordedFailures()).toContain("Unexpected network request: https://example.com/leak");
  expect(scenario.consumeFailures()).toContain("Unexpected network request: https://example.com/leak");
});

test("외부 WebSocket 요청도 차단되고 시나리오 실패 목록에 남는다", async ({ page, scenario }) => {
  await page.goto("/");
  const closeCode = await page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const socket = new WebSocket("wss://example.com/ws");
        socket.onclose = (event) => resolve(event.code);
      }),
  );
  expect(closeCode).toBe(1008);
  await expect.poll(() => scenario.recordedFailures()).toContain("Unexpected WebSocket: wss://example.com/ws");
  expect(scenario.consumeFailures()).toContain("Unexpected WebSocket: wss://example.com/ws");
});
