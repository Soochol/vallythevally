import type { Page } from "@playwright/test";
import { marketLayout, seedVaultKeys, showDirectMeta, test, CODE, PUBLIC_SESSION } from "./fixtures/direct-app";
import { clickVaultButton, expectVaultFitsContent, waitVaultFrame } from "./fixtures/vault";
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

test("증권사 · 계좌의 상세 셋은 한 창 안에서 열리고 닫히며 대화상자는 늘 하나다", async ({ page, context, gateway, scenario }) => {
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

  await brokerLink(page, /^다른 기기에서도 쓰기/).click();
  await expectDetail(page, "다른 기기에서도 쓰기");
  await expect(dialog(page).getByTestId("vault-sync")).toBeVisible();
  await backButton(page, "증권사 · 계좌").click();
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
  await dialog(page).getByRole("radio", { name: /^키움증권/ }).click();
  await waitVaultFrame(dialog(page), "add");
  await dialog(page).getByRole("tab", { name: /^화면/ }).click();
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(dialog(page).getByRole("tab", { name: /^화면/ })).toHaveAttribute("aria-selected", "true");
  await expect(dialog(page).getByRole("heading", { name: "계좌 연결" })).toHaveCount(0);

  await dialog(page).getByRole("tab", { name: /^증권사 · 계좌/ }).click();
  await brokerLink(page, /^다른 기기에서도 쓰기/).click();
  await expectDetail(page, "다른 기기에서도 쓰기");
  await dialog(page).getByRole("button", { name: "닫기" }).first().click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("계좌 연결은 처음에 증권사 고르기만 보이고, 토스를 고르면 토스 안내와 금고 칸만 보인다", async ({ page, context, gateway, scenario }) => {
  await showDirectMeta(context, gateway);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await seedVaultKeys(page, [KEY_ONE]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  await page.getByRole("button", { name: "계좌 연결" }).click();
  await expectDetail(page, "계좌 연결");

  const radios = dialog(page).getByRole("radiogroup", { name: "증권사" }).getByRole("radio");
  await expect(radios).toHaveCount(3);
  for (let index = 0; index < 3; index += 1) {
    await expect(radios.nth(index)).toHaveAttribute("aria-checked", "false");
  }
  await expect(dialog(page).getByText("연결할 증권사를 고르세요")).toBeVisible();
  await expect(dialog(page).locator("iframe")).toHaveCount(0);
  await expect(dialog(page).getByRole("link")).toHaveCount(0);
  await dialog(page).screenshot({ path: "../target/ux-screens/2422-add-initial.png", animations: "disabled", caret: "hide" });

  await dialog(page).getByRole("radio", { name: /^토스증권/ }).click();
  const toss = dialog(page).getByRole("group", { name: "토스" });
  await expect(toss.getByRole("heading", { level: 3 })).toHaveText("1. 토스 포털에서 IP를 등록하고 키를 받습니다");
  await expect(toss.getByRole("link", { name: "토스 포털 열기" })).toBeVisible();
  await expect(dialog(page).getByRole("group", { name: "키움" })).toHaveCount(0);
  await expect(dialog(page).getByRole("group", { name: "한국투자" })).toHaveCount(0);
  await expect(dialog(page).getByRole("link", { name: /키움|한국투자|포털 열고/ })).toHaveCount(0);

  const frame = await waitVaultFrame(dialog(page), "add");
  await expect(frame.getByRole("combobox", { name: "증권사" })).toBeHidden();
  await expect(frame.getByLabel("계좌번호")).toBeHidden();
  await expect(frame.getByLabel("HTS ID")).toBeHidden();
  await expect(frame.getByRole("button", { name: "토스 키 저장" })).toBeVisible();
});

test("계좌가 없을 때 증권사 · 계좌의 계좌 연결도 같은 화면을 열고, 증권사별 입력 칸과 저장을 맞춘다", async ({ page, context, gateway, scenario }) => {
  await showDirectMeta(context, gateway);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  await expectBrokerMenu(page);
  await expect(dialog(page).getByText("연결된 계좌가 없습니다")).toBeVisible();

  await dialog(page).getByRole("button", { name: "계좌 연결" }).click();
  await expectDetail(page, "계좌 연결");
  await expect(page.getByRole("dialog", { name: "처음 설정 · 증권사 키" })).toHaveCount(0);

  await dialog(page).getByRole("radio", { name: /^키움증권/ }).click();
  let frame = await waitVaultFrame(dialog(page), "add");
  await expect(frame.getByLabel("계좌번호")).toBeHidden();
  await expect(frame.getByLabel("HTS ID")).toBeHidden();
  await frame.getByRole("textbox", { name: "키 이름" }).fill("키움주");
  await frame.getByRole("textbox", { name: "앱키" }).fill("KIWOOM-ADD-KEY-001");
  await frame.getByLabel("시크릿").fill("KIWOOM-ADD-SEC-001");
  await clickVaultButton(dialog(page), "add", "키움 키 저장");
  await expectBrokerMenu(page);
  await expect(dialog(page).getByTestId("broker-group-kiwoom")).toContainText("키움주");

  await dialog(page).getByRole("button", { name: "계좌 연결" }).click();
  await expectDetail(page, "계좌 연결");
  await dialog(page).getByRole("radio", { name: /^한국투자증권/ }).click();
  frame = await waitVaultFrame(dialog(page), "add");
  await expect(frame.getByLabel("계좌번호")).toBeVisible();
  await expect(frame.getByLabel("HTS ID")).toBeVisible();
  await frame.getByRole("textbox", { name: "키 이름" }).fill("한투주");
  await frame.getByRole("textbox", { name: "앱키" }).fill("KIS-ADD-KEY-001");
  await frame.getByLabel("시크릿").fill("KIS-ADD-SEC-001");
  await frame.getByLabel("계좌번호").fill("12345678-01");
  await frame.getByLabel("HTS ID").fill("htsadd01");
  await clickVaultButton(dialog(page), "add", "한국투자 키 저장");
  const appOrderNotice = page.getByRole("alertdialog", { name: "주문은 데스크톱 앱에서" });
  await appOrderNotice.getByRole("button", { name: "확인" }).click();
  await expect(appOrderNotice).toHaveCount(0);
  await expectBrokerMenu(page);
  await expect(dialog(page).getByTestId("broker-group-kis")).toContainText("한투주");

  await dialog(page).getByRole("button", { name: "계좌 연결" }).click();
  await expectDetail(page, "계좌 연결");
  await dialog(page).getByRole("radio", { name: /^토스증권/ }).click();
  frame = await waitVaultFrame(dialog(page), "add");
  await expect(frame.getByLabel("계좌번호")).toBeHidden();
  await expect(frame.getByLabel("HTS ID")).toBeHidden();
  await frame.getByRole("textbox", { name: "키 이름" }).fill("토스주");
  await frame.getByRole("textbox", { name: "앱키" }).fill("TOSS-ADD-KEY-001");
  await frame.getByLabel("시크릿").fill("TOSS-ADD-SEC-001");
  await clickVaultButton(dialog(page), "add", "토스 키 저장");
  await expectBrokerMenu(page);
  await expect(dialog(page).getByTestId("broker-group-toss")).toContainText("토스주");
});

test("940x584 설정 창에서 어느 증권사를 골라도 스크롤 없이 저장 단추까지 보인다", async ({ page, context, gateway, scenario }) => {
  await showDirectMeta(context, gateway);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await context.route("https://api.ipify.org/**", (route) => route.fulfill({ status: 200, contentType: "text/plain", headers: { "access-control-allow-origin": "*" }, body: "203.0.113.7\n" }));
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  await dialog(page).getByRole("button", { name: "계좌 연결" }).click();
  await expectDetail(page, "계좌 연결");

  const brokers = [
    { id: "kiwoom", radio: /^키움증권/, save: "키움 키 저장" },
    { id: "kis", radio: /^한국투자증권/, save: "한국투자 키 저장" },
    { id: "toss", radio: /^토스증권/, save: "토스 키 저장" },
  ] as const;

  const measure = async (id: string, phase: string, saveLabel: string) => {
    const frame = await waitVaultFrame(dialog(page), "add");
    await expect(frame.getByRole("button", { name: saveLabel })).toBeVisible();
    const body = dialog(page).locator(".sys-body");
    const metrics = await body.evaluate((node) => ({
      scrollHeight: node.scrollHeight,
      clientHeight: node.clientHeight,
      bottom: node.getBoundingClientRect().bottom,
    }));
    const saveBox = (await frame.getByRole("button", { name: saveLabel }).boundingBox())!;
    console.log(JSON.stringify({ broker: id, phase, scrollHeight: metrics.scrollHeight, clientHeight: metrics.clientHeight, saveBottom: Math.round(saveBox.y + saveBox.height), bodyBottom: Math.round(metrics.bottom) }));
    expect(metrics.scrollHeight, `${id} ${phase}`).toBeLessThanOrEqual(metrics.clientHeight);
    expect(saveBox.y + saveBox.height, `${id} ${phase} save button`).toBeLessThanOrEqual(metrics.bottom);
  };

  for (const broker of brokers) {
    await dialog(page).getByRole("radio", { name: broker.radio }).click();
    await measure(broker.id, "before-ip", broker.save);
  }

  await dialog(page).getByRole("button", { name: "IP 확인", exact: true }).click();
  await expect(dialog(page).getByTestId("add-ip-value")).toHaveText("203.0.113.7");

  for (const broker of brokers) {
    await dialog(page).getByRole("radio", { name: broker.radio }).click();
    await measure(broker.id, "after-ip", broker.save);
    await dialog(page).screenshot({ path: `../target/ux-screens/2422-add-${broker.id}.png`, animations: "disabled", caret: "hide" });
  }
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
  await dialog(page).getByRole("radio", { name: /^키움증권/ }).click();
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
  await dialog(page).getByRole("radio", { name: /^키움증권/ }).click();
  const frame = await waitVaultFrame(dialog(page), "add");
  await frame.getByRole("textbox", { name: "앱키" }).focus();
  await page.keyboard.press("Escape");
  await expectBrokerMenu(page);

  await page.getByRole("button", { name: "계좌 연결" }).click();
  await dialog(page).getByRole("radio", { name: /^키움증권/ }).click();
  await waitVaultFrame(dialog(page), "add");
  await frame.getByRole("button", { name: "키움 키 저장" }).focus();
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

  test("증권사 · 계좌의 상세 셋은 390px에서 가로로 넘치지 않고 뒤로 단추를 포함해 누르는 곳이 44px 이상이다", async ({ page, context, gateway, scenario }) => {
    await showDirectMeta(context, gateway);
    marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
    await seedVaultKeys(page, [KEY_ONE]);
    await page.goto("/");
    await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
    await openPhoneMoreItem(page, "증권사 · 계좌");
    const keySwitch = (await page.getByRole("switch", { name: `${KEY_ONE.label} 이 기기에서 쓰기` }).boundingBox())!;
    expect(Math.min(keySwitch.width, keySwitch.height)).toBeGreaterThanOrEqual(44);
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
    const details = [
      { title: "다른 기기에서도 쓰기", opener: brokerLink(page, /^다른 기기에서도 쓰기/), vaultView: null },
      { title: KEY_ONE.label, opener: page.getByRole("button", { name: `${KEY_ONE.label} 키 교체 · 삭제` }), vaultView: "key" },
      { title: "계좌 연결", opener: dialog(page).getByRole("button", { name: "계좌 연결", exact: true }), vaultView: "add" },
    ] as const;
    for (const { title, opener, vaultView } of details) {
      await opener.click();
      await expect(dialog(page).getByRole("heading", { name: title, level: 2 })).toBeFocused();
      if (vaultView === "add") {
        await expectTouchTargets(page);
        await expectNoHorizontalScroll(page);
        await dialog(page).getByRole("radio", { name: /^키움증권/ }).click();
      }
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
