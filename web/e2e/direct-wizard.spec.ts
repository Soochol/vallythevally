import type { Locator, Page } from "@playwright/test";
import { APP_ORIGIN, KeyOwnerDesk, OrderAuditDesk, PUBLIC_SESSION, showDirectMeta } from "./fixtures/direct-app";
import { SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { clickVaultButton, leaveSavedKeyStep, SyntheticGateway, VAULT_ORIGIN, waitVaultFrame } from "./fixtures/vault";
import { ACCOUNT } from "./fixtures/vault-engine";
import { cell, expect, test as base } from "./harness";
import { PHONE } from "./phone";
import { accountMenuButton, openKeyWizardFromMenu } from "./system-menu";

const APP_KEY = "SYNTH-APPKEY-wizard-e2e";
const SECRET = "SYNTH-SECRET-wizard-e2e";

const test = base.extend<{ kiwoom: SyntheticKiwoom; audits: OrderAuditDesk; owners: KeyOwnerDesk; gateway: SyntheticGateway }>({
  kiwoom: async ({}, use) => {
    const kiwoom = await SyntheticKiwoom.start(VAULT_ORIGIN);
    kiwoom.accounts = { [APP_KEY]: ACCOUNT };
    await use(kiwoom);
    await kiwoom.stop();
  },
  audits: async ({ context }, use) => {
    const desk = await OrderAuditDesk.install(context, VAULT_ORIGIN);
    await use(desk);
    await desk.stop();
  },
  owners: async ({ context }, use) => {
    await use(await KeyOwnerDesk.install(context));
  },
  gateway: async ({ context, scenario, kiwoom, audits, owners }, use) => {
    void owners;
    scenario.publicMode.enable(PUBLIC_SESSION);
    const gateway = await SyntheticGateway.install(context, APP_ORIGIN);
    gateway.brokerEndpoints = { restUrl: kiwoom.restUrl, wsUrl: kiwoom.wsUrl, connectSources: `${kiwoom.connectSources} https://api.ipify.org`, auditUrl: audits.url };
    await showDirectMeta(context, gateway);
    await use(gateway);
  },
});

const vault = (page: Page) => page.frameLocator('iframe[title="증권사 키 금고"]');

async function toKeyStep(wizard: Locator) {
  await wizard.getByRole("button", { name: /^키움증권/ }).click();
  await wizard.getByRole("button", { name: "다음" }).click();
  await wizard.getByLabel("포털에 이 IP를 등록했습니다").check();
  await wizard.getByRole("button", { name: "다음" }).click();
}

async function openWizard(page: Page) {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openKeyWizardFromMenu(page);
  return page.getByRole("dialog", { name: "처음 설정 · 증권사 키" });
}

async function saveKey(page: Page, appKey: string) {
  const frame = await waitVaultFrame(page, "keys");
  await frame.getByRole("textbox", { name: "앱키" }).fill(appKey);
  await frame.getByLabel("시크릿").fill(SECRET);
  await clickVaultButton(page, "keys", "키 저장");
}

test("키를 저장하면 입력 폼이 접히고, 하나 더 추가는 기존 키를 남기며 교체는 하나만 바꾼다", async ({ page, gateway }) => {
  const wizard = await openWizard(page);
  await toKeyStep(wizard);
  const frame = vault(page);
  const appKey = frame.getByRole("textbox", { name: "앱키" });
  const rows = frame.getByRole("listitem");

  await saveKey(page, APP_KEY);
  await expect(rows).toHaveCount(1);
  await expect(appKey).toBeHidden();
  await clickVaultButton(page, "keys", "키 교체");
  await expect(frame.getByText("키움증권 키를 새 값으로 바꿉니다.")).toBeVisible();
  await expect(appKey).toBeFocused();
  await saveKey(page, "OTHER-APPKEY-replaced");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("OTHE••••");

  await clickVaultButton(page, "keys", "키 하나 더 추가");
  await expect(frame.getByText("키움증권 키를 넣습니다.")).toBeVisible();
  await saveKey(page, "THIRD-APPKEY-added");
  await expect(rows).toHaveCount(2);
  await expect(appKey).toBeHidden();
  await expect(frame.getByRole("button", { name: "키 교체" })).toBeHidden();
  expect(gateway.received).toEqual([]);
});

test("보안 칸이 늦게 준비돼도 이미 고른 증권사 단계에서 넘어가지 않고 차례대로 키 입력까지 간다", async ({ page, gateway }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await accountMenuButton(page).click();
  const startWizard = page.getByRole("menu", { name: "계정 메뉴" }).getByRole("menuitem", { name: "키 등록 시작" });
  await expect(startWizard).toBeVisible();
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route((url) => url.origin === VAULT_ORIGIN, async (route) => {
    if (route.request().resourceType() === "document") await held;
    await route.fallback();
  });
  await startWizard.click();
  const wizard = page.getByRole("dialog", { name: "처음 설정 · 증권사 키" });
  const steps = wizard.getByRole("list", { name: "설정 단계" }).getByRole("listitem");
  await wizard.getByRole("button", { name: /^키움증권/ }).click();
  release();
  await expect(vault(page).locator("#vault")).toHaveAttribute("data-view", /.+/);
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(steps.nth(0)).toHaveAttribute("aria-current", "step");
  await wizard.getByRole("button", { name: "다음" }).click();
  await wizard.getByLabel("포털에 이 IP를 등록했습니다").check();
  await wizard.getByRole("button", { name: "다음" }).click();
  await expect(steps.nth(2)).toHaveAttribute("aria-current", "step");
  expect(gateway.received).toEqual([]);
});

test("보안 칸 띠는 개발자 표현 없이 한 줄이고 주소는 자세히를 눌러야 보인다", async ({ page, gateway }) => {
  const wizard = await openWizard(page);
  await toKeyStep(wizard);
  await expect(wizard.getByText("키 전용 보안 칸")).toBeVisible();
  await expect(wizard).toContainText("이 칸의 내용은 tikk 화면이 읽지 못하고 이 브라우저에만 보관됩니다.");
  await expect(wizard).not.toContainText("iframe");
  await expect(wizard.getByText(VAULT_ORIGIN)).toBeHidden();
  await wizard.getByText("자세히", { exact: true }).click();
  await expect(wizard.getByText(VAULT_ORIGIN)).toBeVisible();
  expect(gateway.received).toEqual([]);
});

test("마법사는 증권사·준비·키 입력·연결 네 단계이고, 로그인 안내를 되풀이하지 않는다", async ({ page, gateway }) => {
  const wizard = await openWizard(page);
  const steps = wizard.getByRole("list", { name: "설정 단계" }).getByRole("listitem");
  await expect(steps).toHaveText([/^1\. 증권사/, /^2\. 준비/, /^3\. 키 입력/, /^4\. 연결/]);
  await expect(wizard).not.toContainText("계정으로 로그인했습니다");
  await toKeyStep(wizard);
  await expect(wizard).toContainText("포털에서 받은 값을 그대로 붙여 넣으세요.");
  await saveKey(page, APP_KEY);
  await leaveSavedKeyStep(wizard);
  await expect(steps.nth(3)).toHaveAttribute("aria-current", "step");
  await expect(wizard.getByRole("button", { name: "주문 서버에 연결" })).toHaveCount(0);
  await expect(wizard.getByRole("button", { name: "완료" })).toBeVisible();
  expect(await wizard.innerText()).not.toContain("게이트웨이");
  expect(gateway.received).toEqual([]);
  expect(gateway.gatewayRequests).toEqual([]);
});

test("연결한 뒤의 다른 기기에서도 쓰기는 보안 칸에 비밀번호 창을 열어 올린다", async ({ page, gateway }) => {
  const wizard = await openWizard(page);
  await toKeyStep(wizard);
  await saveKey(page, APP_KEY);
  await leaveSavedKeyStep(wizard);
  await expect(wizard.getByRole("button", { name: "완료" })).toBeVisible();
  await expect(wizard.getByTestId("vault-sync")).toHaveCount(0);

  await wizard.getByRole("button", { name: "다른 기기에서도 쓰기" }).click();
  await wizard.getByTestId("vault-sync").getByRole("button", { name: "서버에 저장" }).click();
  const frame = await waitVaultFrame(page, "sync");
  const password = "합성-동기화-비밀번호-노을";
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill(password);
  await frame.getByLabel("동기화 비밀번호 확인").fill(password);
  await clickVaultButton(page, "sync", "암호화해 올리기", { waitHidden: true });
  await expect(wizard.getByTestId("vault-sync-status")).toHaveText("저장됨 · v1");
  await expect(wizard.getByText("키 전용 보안 칸")).toBeHidden();
  expect(gateway.blobRequests.filter((request) => request.method === "PUT")).toHaveLength(1);
});

test.describe("휴대폰", () => {
  test.use(PHONE);

  test("단계 표시는 지금 단계 한 줄이다", async ({ page, gateway }) => {
    await page.goto("/?tab=me");
    await openKeyWizardFromMenu(page);
    const wizard = page.getByRole("dialog", { name: "처음 설정 · 증권사 키" });
    await toKeyStep(wizard);
    await expect(wizard.getByText("3 / 4 · 키 입력")).toBeVisible();
    expect(gateway.received).toEqual([]);
  });

  test("금고 입력 칸은 가로로 넘치지 않고 누를 것이 모두 44px 이상이다", async ({ page, gateway }) => {
    await page.goto("/?tab=me");
    await openKeyWizardFromMenu(page);
    await toKeyStep(page.getByRole("dialog", { name: "처음 설정 · 증권사 키" }));
    const frame = vault(page);
    await expect(frame.getByRole("textbox", { name: "앱키" })).toBeVisible();

    const fits = () =>
      frame.locator("#vault").evaluate((root) => {
        const view = root.ownerDocument.documentElement;
        const small = Array.from(root.querySelectorAll<HTMLElement>("button, input, select"))
          .filter((node) => node.checkVisibility())
          .map((node) => ({ name: node.ariaLabel ?? node.textContent, width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height }))
          .filter((box) => box.width < 43.5 || box.height < 43.5);
        return { overflow: Math.max(0, view.scrollWidth - view.clientWidth), small };
      });
    expect(await fits()).toEqual({ overflow: 0, small: [] });

    await saveKey(page, APP_KEY);
    await expect(frame.getByRole("button", { name: "키 하나 더 추가" })).toBeVisible();
    expect(await fits()).toEqual({ overflow: 0, small: [] });
    expect(gateway.received).toEqual([]);
  });
});
