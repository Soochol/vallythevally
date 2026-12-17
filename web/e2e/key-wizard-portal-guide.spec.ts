import type { BrowserContext, Page } from "@playwright/test";
import { APP_ORIGIN, showDirectMeta } from "./fixtures/direct-app";
import { SyntheticGateway } from "./fixtures/vault";
import { cell, expect, test as base } from "./harness";
import { openSystemSettings } from "./system-menu";

const PORTAL = "https://openapi.kiwoom.com/mgmt/VOpenApiRegView";

const test = base.extend<{ gateway: SyntheticGateway }>({
  gateway: async ({ context, scenario }, use) => {
    scenario.publicMode.enable({ provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 });
    scenario.on("/v1/orders/ledger", () => ({ body: { version: 0, open: [], claimed: [], results: [] } }));
    const gateway = await SyntheticGateway.install(context, APP_ORIGIN);
    await showDirectMeta(context, gateway);
    await context.route("https://openapi.kiwoom.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>portal</title>" }));
    await context.route("https://api.ipify.org/**", (route) => route.fulfill({ status: 200, body: "203.0.113.7", contentType: "text/plain", headers: { "access-control-allow-origin": "*" } }));
    await use(gateway);
  },
});

async function openPrepareStep(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  await page.getByRole("button", { name: "계좌 연결" }).click();
  const wizard = page.getByRole("dialog", { name: "처음 설정 · 증권사 키" });
  await wizard.getByRole("button", { name: /^키움증권/ }).click();
  await wizard.getByRole("button", { name: "다음" }).click();
  return wizard;
}

async function openGuide(context: BrowserContext, page: Page) {
  await page.getByRole("link", { name: "포털 열고 안내 띄우기" }).click();
  await expect.poll(() => context.pages().map((opened) => opened.url())).toEqual(expect.arrayContaining([PORTAL, "about:blank"]));
  const guide = context.pages().find((opened) => opened.url() === "about:blank")!;
  await expect(guide.getByRole("region", { name: "포털 안내" })).toBeVisible();
  return guide;
}

test("포털 링크를 한 번 누르면 포털 탭과 안내 창이 함께 열리고, 끝까지 넘기면 창이 닫히고 확인 칸에 초점이 간다", async ({ page, context, gateway }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const wizard = await openPrepareStep(page);
  await wizard.getByRole("button", { name: "이 PC의 공인 IP 확인" }).click();
  await expect(wizard).toContainText("203.0.113.7");
  const guide = await openGuide(context, page);
  await expect(wizard.getByRole("link", { name: "포털 다시 열기" })).toBeVisible();

  const heading = guide.getByRole("heading", { level: 4 });
  const next = guide.getByRole("button", { name: "다음" });
  await expect(heading).toHaveText("로그인");
  for (const stage of ["사용 신청", "사용 신청", "계좌 등록", "계좌 등록", "IP 확인"]) {
    await next.click();
    await expect(heading).toHaveText(stage);
  }
  await expect(guide.getByRole("region")).toContainText("203.0.113.7");
  await guide.getByRole("button", { name: "복사" }).click();
  await expect(guide.getByRole("button", { name: "복사됨" })).toBeVisible();
  await next.click();
  await next.click();
  await expect(guide.getByRole("region")).toContainText("한 번만 내려받을 수 있습니다");
  await guide.getByRole("button", { name: "키 입력하러 가기" }).click();

  await expect.poll(() => guide.isClosed()).toBe(true);
  await expect(wizard.getByLabel("포털에 이 IP를 등록했습니다")).toBeFocused();
  await expect(wizard.getByRole("link", { name: "포털 열고 안내 띄우기" })).toBeVisible();
  expect(gateway.received).toEqual([]);
});

test("안내 창은 앱의 테마와 글꼴을 쓰고 내용이 창 안에 들어간다", async ({ page, context, gateway }) => {
  await openPrepareStep(page);
  const guide = await openGuide(context, page);
  const look = (target: Page) => target.evaluate(() => ({ theme: document.documentElement.dataset.theme, font: getComputedStyle(document.body).fontFamily }));
  expect(await look(guide)).toEqual(await look(page));
  const region = guide.getByRole("region", { name: "포털 안내" });
  await expect.poll(() => region.evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0);
  expect(gateway.received).toEqual([]);
});

test("준비 단계를 떠나면 떠 있던 안내 창도 닫힌다", async ({ page, context, gateway }) => {
  const wizard = await openPrepareStep(page);
  const guide = await openGuide(context, page);
  await wizard.getByRole("button", { name: "이전" }).click();
  await expect.poll(() => guide.isClosed()).toBe(true);
  expect(gateway.received).toEqual([]);
});
