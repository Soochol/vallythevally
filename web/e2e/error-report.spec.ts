import type { Page } from "@playwright/test";
import { SAMPLE_COLLECTOR_COVERAGE, SAMPLE_COLLECTOR_DISK, SAMPLE_COLLECTOR_STATUS_PAGE, SAMPLE_OPS_STATUS, SAMPLE_SERVICE_SETTINGS, sampleOpsTraffic } from "./fixtures/operator/opsData";
import { RequestsFixture } from "./fixtures/requests";
import { expect, test } from "./harness";

const CRASH = "시험용 그리기 실패";

async function failRenderUntilRecovered(page: Page, message: string) {
  await page.addInitScript((text) => {
    const nativeContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
      if (sessionStorage.getItem("render-recovered") === null && document.querySelector(".desktop-topbar")) throw new Error(text);
      return Reflect.apply(nativeContext, this, args);
    } as typeof nativeContext;
  }, message);
}

const recoverRender = (page: Page) => page.evaluate(() => sessionStorage.setItem("render-recovered", "true"));
const crashScreen = (page: Page) => page.getByRole("alert").filter({ hasText: "화면을 그리다 문제가 생겼습니다" });

test.use({ viewport: { width: 1440, height: 900 } });

test("로그인한 사용자는 보낼 내용을 확인하고 설명을 덧붙여 오류를 보내며 운영 페이지 요청사항에 오류로 보인다", async ({ page, scenario }) => {
  const fixture = new RequestsFixture(scenario, { accountId: "acct-op", nickname: "운영자", roles: ["operator"] });
  scenario.reply("/v1/ops/status", { body: SAMPLE_OPS_STATUS });
  scenario.reply("/v1/ops/traffic", { body: sampleOpsTraffic("today") });
  scenario.reply("/v1/ops/service-settings", { body: SAMPLE_SERVICE_SETTINGS });
  scenario.reply("/v1/ops/collector/status", { body: SAMPLE_COLLECTOR_STATUS_PAGE });
  scenario.reply("/v1/ops/collector/coverage", { body: SAMPLE_COLLECTOR_COVERAGE });
  scenario.reply("/v1/ops/collector/disk", { body: SAMPLE_COLLECTOR_DISK });
  await failRenderUntilRecovered(page, `${CRASH} ${"긴 내용 ".repeat(600)}`);
  await page.goto("/chart");

  const screen = crashScreen(page);
  await screen.getByRole("button", { name: "오류 보내기", exact: true }).click();
  const form = screen.getByRole("form", { name: "오류 보내기" });
  const preview = form.getByRole("region", { name: "보낼 내용" });
  await expect(preview).toContainText(`Error: ${CRASH}`);
  await expect(preview).toContainText("차트 · Chrome");
  await expect(preview).toContainText("1440×900");
  expect(fixture.createdPayloads).toEqual([]);

  await form.getByRole("textbox", { name: "설명" }).fill("화면을 열자마자 이렇게 됐습니다");
  await form.getByRole("button", { name: "보내기", exact: true }).click();

  await expect(screen.getByRole("button", { name: "보냈습니다", exact: true })).toBeDisabled();
  await expect(form).toHaveCount(0);
  expect(fixture.createdPayloads).toHaveLength(1);
  const sent = fixture.createdPayloads[0]!;
  expect(sent.kind).toBe("bug");
  expect(sent.screenContext).toEqual({ screen: "차트", browser: expect.stringContaining("Chrome"), viewport: "1440×900", appVersion: expect.stringContaining("웹 ") });
  expect(sent.body.startsWith(`화면을 열자마자 이렇게 됐습니다\n\nError: ${CRASH}`)).toBe(true);
  expect(Array.from(sent.body).length).toBeGreaterThan(1900);
  expect(Array.from(sent.body).length).toBeLessThanOrEqual(2000);

  await recoverRender(page);
  await page.goto("/ops");
  const main = page.getByRole("main", { name: "운영" });
  await main.getByRole("tab", { name: /요청사항/ }).click();
  await expect(main.locator(".rq-row")).toContainText("화면을 열자마자 이렇게 됐습니다");
  await expect(main.locator(".rq-head")).toContainText("오류");
  await expect(main.locator(".rq-head")).toContainText("차트 · Chrome");
});

test("보내지 못하면 서버가 알려 준 이유를 보이고 쓴 글을 남기며 오류 내용 복사는 계속 쓸 수 있다", async ({ page, scenario }) => {
  new RequestsFixture(scenario, { rateLimitedMessage: "요청은 24시간에 10건까지 보낼 수 있습니다" });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await failRenderUntilRecovered(page, CRASH);
  await page.goto("/chart");

  const screen = crashScreen(page);
  await screen.getByRole("button", { name: "오류 보내기", exact: true }).click();
  const form = screen.getByRole("form", { name: "오류 보내기" });
  await form.getByRole("textbox", { name: "설명" }).fill("남아야 하는 글");
  await form.getByRole("button", { name: "보내기", exact: true }).click();

  await expect(form.getByRole("status")).toHaveText("보내지 못했습니다. 요청은 24시간에 10건까지 보낼 수 있습니다");
  await expect(form.getByRole("textbox", { name: "설명" })).toHaveValue("남아야 하는 글");
  await expect(form.getByRole("button", { name: "보내기", exact: true })).toBeEnabled();
  await screen.getByRole("button", { name: "오류 내용 복사", exact: true }).click();
  await expect(screen.getByRole("button", { name: "복사했습니다", exact: true })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`Error: ${CRASH}`);
});

for (const { name, arrange } of [
  { name: "로그인하지 않았으면", arrange: (scenario: import("./harness").Scenario) => { scenario.publicMode.enable(null); scenario.publicMode.visitorAccess = "realtime"; } },
  { name: "로컬 모드에서는", arrange: () => {} },
]) {
  test(`${name} 오류 화면에 오류 보내기가 없고 복사만 있다`, async ({ page, scenario }) => {
    arrange(scenario);
    await failRenderUntilRecovered(page, CRASH);
    await page.goto("/chart");

    const screen = crashScreen(page);
    await expect(screen.getByRole("button", { name: "오류 내용 복사", exact: true })).toBeVisible();
    await expect(screen.getByRole("button", { name: "오류 보내기", exact: true })).toHaveCount(0);
  });
}
