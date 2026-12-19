import type { Page } from "@playwright/test";
import { marketLayout, seedVaultKeys, showDirectMeta, test, CODE, PUBLIC_SESSION } from "./fixtures/direct-app";
import { expectVaultFitsContent, waitVaultFrame } from "./fixtures/vault";
import { KEY_ONE } from "./fixtures/vault-engine";
import { cell, expect } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, openPhoneMoreItem, PHONE, PHONE_LANDSCAPE } from "./phone";
import { openSystemSettings } from "./system-menu";

const dialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const brokerLink = (page: Page, name: RegExp) => page.getByTestId("direct-broker-links").getByRole("button", { name });
const backButton = (page: Page, menu: string) => dialog(page).getByRole("button", { name: `${menu}로 돌아가기` });

async function expectDetail(page: Page, title: string) {
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(dialog(page).getByRole("heading", { name: title, level: 2 })).toBeFocused();
}

async function expectBrokerMenu(page: Page) {
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(dialog(page).getByRole("tab", { name: /^증권사 · 계좌/ })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByTestId("direct-keys")).toBeVisible();
}

test("증권사 · 계좌의 상세 넷은 한 창 안에서 열리고 닫히며 대화상자는 늘 하나다", async ({ page, context, gateway, scenario }) => {
  await showDirectMeta(context, gateway);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await seedVaultKeys(page, [KEY_ONE]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  await expectBrokerMenu(page);
  const box = (await dialog(page).boundingBox())!;
  expect([Math.round(box.width), Math.round(box.height)]).toEqual([940, 584]);

  await brokerLink(page, /^이 PC의 IP/).click();
  await expectDetail(page, "이 PC의 IP");
  await expect(dialog(page).getByRole("button", { name: "IP 확인", exact: true })).toBeVisible();
  await backButton(page, "증권사 · 계좌").click();
  await expectBrokerMenu(page);
  await expect(brokerLink(page, /^이 PC의 IP/)).toBeFocused();

  await brokerLink(page, /^다른 기기에서도 쓰기/).click();
  await expectDetail(page, "다른 기기에서도 쓰기");
  await expect(dialog(page).getByTestId("vault-sync")).toBeVisible();
  await page.keyboard.press("Escape");
  await expectBrokerMenu(page);
  await expect(brokerLink(page, /^다른 기기에서도 쓰기/)).toBeFocused();

  const manage = page.getByRole("button", { name: `${KEY_ONE.label} 키 교체 · 삭제` });
  await manage.click();
  await expectDetail(page, KEY_ONE.label);
  await waitVaultFrame(dialog(page), "key");
  await page.keyboard.press("Escape");
  await expectBrokerMenu(page);
  await expect(manage).toBeFocused();

  await page.getByRole("button", { name: "계좌 연결" }).click();
  await expectDetail(page, "계좌 연결");
  await waitVaultFrame(dialog(page), "add");
  await dialog(page).getByRole("tab", { name: /^화면/ }).click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(dialog(page).getByRole("tab", { name: /^화면/ })).toHaveAttribute("aria-selected", "true");
  await expect(dialog(page).getByRole("heading", { name: "계좌 연결" })).toHaveCount(0);

  await dialog(page).getByRole("tab", { name: /^증권사 · 계좌/ }).click();
  await brokerLink(page, /^이 PC의 IP/).click();
  await expectDetail(page, "이 PC의 IP");
  await dialog(page).getByRole("button", { name: "닫기" }).first().click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("계좌가 있어도 계좌 연결에서 키움 포털과 안내 창을 함께 띄우고, 상세를 떠나면 안내 창이 닫힌다", async ({ page, context, gateway, scenario }) => {
  await showDirectMeta(context, gateway);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await seedVaultKeys(page, [KEY_ONE]);
  await context.route("https://openapi.kiwoom.com/**", (route) => route.fulfill({ contentType: "text/html", body: "<title>portal</title>" }));
  await context.route("https://api.ipify.org/**", (route) => route.fulfill({ status: 200, contentType: "text/plain", headers: { "access-control-allow-origin": "*" }, body: "203.0.113.7\n" }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  await page.getByRole("button", { name: "계좌 연결" }).click();
  await expectDetail(page, "계좌 연결");
  await dialog(page).getByRole("button", { name: "IP 확인", exact: true }).click();
  await expect(dialog(page).getByTestId("add-ip-value")).toHaveText("203.0.113.7");

  const kiwoom = dialog(page).getByRole("group", { name: "키움" });
  await kiwoom.getByRole("link", { name: "포털 열고 안내 띄우기" }).click();
  await expect.poll(() => context.pages().map((opened) => opened.url())).toEqual(expect.arrayContaining(["https://openapi.kiwoom.com/mgmt/VOpenApiRegView", "about:blank"]));
  const guide = context.pages().find((opened) => opened.url() === "about:blank")!;
  const region = guide.getByRole("region", { name: "포털 안내" });
  await expect(region).toBeVisible();
  await expect(kiwoom.getByRole("link", { name: "포털 다시 열기" })).toBeVisible();

  const next = guide.getByRole("button", { name: "다음" });
  for (let step = 1; step < 6; step += 1) await next.click();
  await expect(guide.getByRole("heading", { level: 4 })).toHaveText("IP 확인");
  await expect(region).toContainText("203.0.113.7");

  await backButton(page, "증권사 · 계좌").click();
  await expectBrokerMenu(page);
  await expect.poll(() => guide.isClosed()).toBe(true);
});

test("금고 칸 안의 Esc는 한 단계 위로 가고, 마지막 단추에서 Tab을 눌러도 초점은 설정 창 안에 남는다", async ({ page, context, gateway, scenario }) => {
  await showDirectMeta(context, gateway);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await seedVaultKeys(page, [KEY_ONE]);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  await page.getByRole("button", { name: "계좌 연결" }).click();
  const frame = await waitVaultFrame(dialog(page), "add");
  await frame.getByRole("textbox", { name: "앱키" }).focus();
  await page.keyboard.press("Escape");
  await expectBrokerMenu(page);

  await page.getByRole("button", { name: "계좌 연결" }).click();
  await waitVaultFrame(dialog(page), "add");
  await frame.getByRole("button", { name: "키 저장" }).focus();
  await page.keyboard.press("Tab");
  await expect(dialog(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog(page).locator(":focus")).toHaveCount(1);
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Shift+Tab");
  await expect(dialog(page).locator("iframe")).toBeFocused();
});

test("셋업 가져오기 상세는 파일을 고르면 열리고 데이터 메뉴로 돌아온다", async ({ page, scenario }) => {
  scenario.publicMode.enable(PUBLIC_SESSION);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  await dialog(page).getByRole("tab", { name: "데이터" }).click();
  await dialog(page).getByLabel("셋업 묶음 파일 선택").setInputFiles({ name: "not-a-bundle.json", mimeType: "application/json", buffer: Buffer.from("{}", "utf8") });
  await expectDetail(page, "셋업 가져오기");
  await expect(dialog(page).getByTestId("setup-bundle-import")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(dialog(page).getByRole("tab", { name: "데이터" })).toHaveAttribute("aria-selected", "true");
  await expect(dialog(page).getByRole("heading", { name: "셋업 가져오기", level: 2 })).toHaveCount(0);
});

test.describe("휴대폰", () => {
  test.use(PHONE);

  test("증권사 · 계좌의 상세 넷은 390px에서 가로로 넘치지 않고 뒤로 단추를 포함해 누르는 곳이 44px 이상이다", async ({ page, context, gateway, scenario }) => {
    await showDirectMeta(context, gateway);
    marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
    await seedVaultKeys(page, [KEY_ONE]);
    await page.goto("/");
    await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
    await openPhoneMoreItem(page, "증권사 · 계좌");
    const keySwitch = (await page.getByRole("switch", { name: `${KEY_ONE.label} 이 기기에서 쓰기` }).boundingBox())!;
    expect(Math.min(keySwitch.width, keySwitch.height)).toBeGreaterThanOrEqual(44);
    await expectTouchTargets(page);
    const details = [
      { title: "이 PC의 IP", opener: brokerLink(page, /^이 PC의 IP/), vaultView: null },
      { title: "다른 기기에서도 쓰기", opener: brokerLink(page, /^다른 기기에서도 쓰기/), vaultView: null },
      { title: KEY_ONE.label, opener: page.getByRole("button", { name: `${KEY_ONE.label} 키 교체 · 삭제` }), vaultView: "key" },
      { title: "계좌 연결", opener: page.getByRole("button", { name: "계좌 연결" }), vaultView: "add" },
    ] as const;
    for (const { title, opener, vaultView } of details) {
      await opener.click();
      await expect(dialog(page).getByRole("heading", { name: title, level: 2 })).toBeFocused();
      if (vaultView !== null) {
        await dialog(page).locator("iframe").scrollIntoViewIfNeeded();
        const frame = await waitVaultFrame(dialog(page), vaultView);
        const heights = await frame.locator("button:visible, input:visible, select:visible").evaluateAll((nodes) => nodes.map((node) => Math.round(node.getBoundingClientRect().height)));
        expect(Math.min(...heights), title).toBeGreaterThanOrEqual(44);
      }
      await expectTouchTargets(page);
      await expectNoHorizontalScroll(page);
      await backButton(page, "증권사 · 계좌").click();
      await expect(page.getByTestId("direct-keys")).toBeVisible();
    }
  });
});

test.describe("가로 휴대폰", () => {
  test.use(PHONE_LANDSCAPE);

  test("계좌 상세의 금고 칸은 화면 아래에 가려져 열려도 높이가 내용에 맞는다", async ({ page, context, gateway, scenario }) => {
    await showDirectMeta(context, gateway);
    marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
    await seedVaultKeys(page, [KEY_ONE]);
    await page.goto("/");
    await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
    await openPhoneMoreItem(page, "증권사 · 계좌");
    await page.getByRole("button", { name: `${KEY_ONE.label} 키 교체 · 삭제` }).click();
    await expect(dialog(page).locator("iframe").contentFrame().locator("#vault")).toHaveAttribute("data-view", "key");
    await expect(dialog(page).locator("iframe")).not.toBeInViewport();
    await expectVaultFitsContent(dialog(page));
  });
});
