import { expect, test } from "./harness";

test("외부 HTTP 요청은 차단되고 시나리오 실패 목록에 남는다", async ({ page, scenario }) => {
  await page.goto("/chart");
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
  await page.goto("/chart");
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

test("외부 요청을 시나리오 실패로 남긴 시험은 시나리오를 닫을 때 그 요청으로 실패한다", async ({ page, scenario }) => {
  await page.goto("/chart");
  await page.evaluate(() => fetch("https://example.com/leak").then(() => "resolved", () => "blocked"));
  await expect.poll(() => scenario.recordedFailures()).toContain("Unexpected network request: https://example.com/leak");
  await expect(scenario.close()).rejects.toThrow("Unexpected network request: https://example.com/leak");
  scenario.consumeFailures();
});

test("IP 주소로 가는 외부 HTTP 요청도 차단되고 시나리오 실패 목록에 남는다", async ({ page, scenario }) => {
  await page.goto("/chart");
  const outcome = await page.evaluate(() => fetch("http://192.0.2.1/leak").then(() => "resolved", (error: unknown) => (error instanceof Error ? error.message : String(error))));
  expect(outcome).not.toBe("resolved");
  await expect.poll(() => scenario.recordedFailures()).toContain("Unexpected network request: http://192.0.2.1/leak");
  expect(scenario.consumeFailures()).toContain("Unexpected network request: http://192.0.2.1/leak");
});
