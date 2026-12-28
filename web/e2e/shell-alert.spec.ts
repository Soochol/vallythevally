import { IP_REJECTED, TOKEN_OK } from "./fixtures/kiwoom-direct/synthetic";
import { CODE, marketLayout, registeredSymbols, seedVaultKeys, showDirectMeta, test as directTest, tradingStamp } from "./fixtures/direct-app";
import { KEY_ONE } from "./fixtures/vault-engine";
import { cell, expect, openShellAlert, shellAlert, test } from "./harness";
import { BASE, cellAt, openOrder, openOrderWindow, ordersOn, status, test as orderTest, tradingApi, writesTo } from "./order-window";

orderTest.describe("호가주문창", () => {
  orderTest.use({ clockStart: tradingStamp("10:00:00") });

  orderTest("실시간이 끊겨도 호가를 조회로 받는 동안은 주문이 나가고, 조회까지 막히면 화면은 두고 새 주문만 막는다", async ({ page, scenario, kiwoom, hub }) => {
    ordersOn(scenario);
    const api = tradingApi(scenario);
    api.open = [openOrder("0000031", "buy", 69_900, 5)];
    hub.rejects.set(CODE, "not_collected");
    await openOrderWindow(page, scenario);
    await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);

    let bookReads = 0;
    let bookDown = false;
    await page.route(`**/api/symbols/${CODE}/order-book**`, (route) => {
      bookReads += 1;
      return bookDown ? route.fulfill({ status: 503, json: { error: { code: "internal", message: "조회 실패", reason: null, retryAt: null, manualActionRequired: false } } }) : route.fallback();
    });
    kiwoom.onWsMessage = (message) => {
      if (message.trnm === "LOGIN") for (const socket of kiwoom.liveSockets()) socket.close();
    };
    for (const socket of kiwoom.liveSockets()) socket.close();
    await expect.poll(() => bookReads).toBeGreaterThan(1);
    await cellAt(page, "buy", BASE).dblclick();
    await expect.poll(() => writesTo(api, "place").length).toBe(1);

    bookDown = true;
    await expect(shellAlert(page)).toContainText("새 주문 막힘");
    await expect(shellAlert(page)).toHaveAttribute("data-tone", "danger");
    await expect(page.getByTestId("price-ladder").locator(".mw-lr")).toHaveCount(20);
    await cellAt(page, "buy", BASE).dblclick();
    await expect(status(page)).toContainText("호가가 멈춰 주문을 보내지 않았습니다");
    expect(writesTo(api, "place")).toHaveLength(1);

    bookDown = false;
    await expect(shellAlert(page)).not.toContainText("새 주문 막힘");
    await expect(status(page).filter({ hasText: "호가가 멈춰" })).toHaveCount(0);
    await cellAt(page, "buy", BASE).dblclick();
    await expect.poll(() => writesTo(api, "place").length).toBe(2);
  });
});

directTest("IP가 등록되지 않으면 위 막대 경고에서 IP 확인·등록 페이지·다시 연결까지 끝낸다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  await context.route("https://api.ipify.org/**", (route) => route.fulfill({ status: 200, contentType: "text/plain", headers: { "access-control-allow-origin": "*" }, body: "203.0.113.7\n" }));
  kiwoom.tokenBody = () => IP_REJECTED;
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await seedVaultKeys(page, [KEY_ONE]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await expect(shellAlert(page)).toHaveText("IP 등록 필요");
  const panel = await openShellAlert(page);
  const steps = panel.getByTestId("ip-register-steps");
  await expect(steps.getByRole("link")).toHaveCount(0);
  await steps.getByRole("button", { name: "IP 확인" }).click();
  await expect(steps).toContainText("203.0.113.7");
  await expect(steps.getByRole("link")).toHaveAttribute("href", /^https:\/\//);
  await panel.screenshot({ path: "../target/ux-screens/shell-alert-ip.png" });

  kiwoom.tokenBody = (appKey, attempt) => TOKEN_OK(`SYNTH-TOKEN-${appKey}-${attempt}`);
  await steps.getByRole("button", { name: "다시 연결" }).click();
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  await expect(shellAlert(page)).toHaveCount(0);
});

for (const width of [1440, 1280, 1100]) {
  test(`너비 ${width}에서 경고가 생겨도 위 막대의 버튼은 움직이지 않고, 1280 미만에서는 아이콘만 보인다`, async ({ page, scenario }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    const bar = page.getByRole("toolbar", { name: "차트 도구 막대" });
    const positions = () => bar.locator("button").evaluateAll((buttons) => buttons.map((button) => Math.round(button.getBoundingClientRect().x)));
    const quiet = await positions();
    expect(quiet.length).toBeGreaterThan(1);
    scenario.live.status({ realtime: "halted", since: 1, backfilling: false });
    await expect(shellAlert(page)).toBeVisible();
    expect(await positions()).toEqual(quiet);
    const problem = page.getByTestId("account-menu-button").locator(".acct-problem");
    await expect(problem).toBeVisible();
    await expect(problem.getByText("실시간 멈춤")).toBeVisible({ visible: width >= 1280 });
    const clock = (await page.getByTestId("topbar-clock").boundingBox())!;
    expect((await problem.boundingBox())!.x).toBeGreaterThanOrEqual(clock.x + clock.width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await openShellAlert(page);
    await page.screenshot({ path: `../target/ux-screens/shell-alert-${width}.png`, clip: { x: 0, y: 0, width, height: 320 } });
  });
}
