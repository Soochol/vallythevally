import type { Locator, Page } from "@playwright/test";
import { SyntheticGateway, VAULT_ORIGIN } from "./fixtures/vault";
import { cell, expect, test as base } from "./harness";
import { openPhoneMoreItem, PHONE } from "./phone";
import { openSystemSettings } from "./system-menu";

const APP_ORIGIN = new URL(process.env.VALLY_E2E_BASE_URL ?? `http://127.0.0.1:${process.env.VALLY_E2E_PORT ?? "4173"}`).origin;
const APP_KEY = "SYNTH-APPKEY-wizard-e2e";
const SECRET = "SYNTH-SECRET-wizard-e2e";

const test = base.extend<{ gateway: SyntheticGateway }>({
  gateway: async ({ context, scenario }, use) => {
    scenario.publicMode.enable({ provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 });
    await use(await SyntheticGateway.install(context, APP_ORIGIN));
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
  await openSystemSettings(page);
  await page.getByTestId("public-wizard-callout").getByRole("button").click();
  return page.getByRole("dialog", { name: "처음 설정 · 증권사 키" });
}

async function saveKey(page: Page, appKey: string) {
  const frame = vault(page);
  await frame.getByRole("textbox", { name: "앱키" }).fill(appKey);
  await frame.getByLabel("시크릿").fill(SECRET);
  await frame.getByRole("button", { name: "키 저장" }).click();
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
  await frame.getByRole("button", { name: "키 교체" }).click();
  await expect(frame.getByText("키움증권 키를 새 값으로 바꿉니다.")).toBeVisible();
  await expect(appKey).toBeFocused();
  await saveKey(page, "OTHER-APPKEY-replaced");
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText("OTHE••••");

  await frame.getByRole("button", { name: "키 하나 더 추가" }).click();
  await expect(frame.getByText("키움증권 키를 넣습니다.")).toBeVisible();
  await saveKey(page, "THIRD-APPKEY-added");
  await expect(rows).toHaveCount(2);
  await expect(appKey).toBeHidden();
  await expect(frame.getByRole("button", { name: "키 교체" })).toBeHidden();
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
  await expect(steps).toHaveText([/^1\. 증권사/, /^2\. 준비/, /^3\. 키 입력/, /^4\. 연결 · 주문/]);
  await expect(wizard).not.toContainText("계정으로 로그인했습니다");
  await toKeyStep(wizard);
  await expect(wizard).toContainText("포털의 앱 관리에서 복사한 값을 그대로 붙여 넣으세요.");
  await saveKey(page, APP_KEY);
  await wizard.getByRole("button", { name: "다음" }).click();
  await expect(steps.nth(3)).toHaveAttribute("aria-current", "step");
  await expect(wizard.getByRole("button", { name: "주문 서버에 연결" })).toBeVisible();
  expect(gateway.received).toEqual([]);
});

test("연결한 뒤의 다른 기기에서도 쓰기는 보안 칸에 비밀번호 창을 열어 올린다", async ({ page, gateway }) => {
  const wizard = await openWizard(page);
  await toKeyStep(wizard);
  await saveKey(page, APP_KEY);
  await wizard.getByRole("button", { name: "다음" }).click();
  await wizard.getByRole("button", { name: "주문 서버에 연결" }).click();
  await expect(wizard.getByRole("button", { name: "완료" })).toBeVisible();
  await expect(wizard.getByTestId("vault-sync")).toHaveCount(0);

  await wizard.getByRole("button", { name: "다른 기기에서도 쓰기" }).click();
  await wizard.getByTestId("vault-sync").getByRole("button", { name: "서버에 저장" }).click();
  const frame = vault(page);
  const password = "합성-동기화-비밀번호-노을";
  await frame.getByLabel("동기화 비밀번호", { exact: true }).fill(password);
  await frame.getByLabel("동기화 비밀번호 확인").fill(password);
  await frame.getByRole("button", { name: "암호화해 올리기" }).click();
  await expect(wizard.getByTestId("vault-sync-status")).toHaveText("저장됨 · v1");
  await expect(wizard.getByText("키 전용 보안 칸")).toBeHidden();
  expect(gateway.blobRequests.filter((request) => request.method === "PUT")).toHaveLength(1);
});

test.describe("휴대폰", () => {
  test.use(PHONE);

  test("단계 표시는 지금 단계 한 줄이다", async ({ page, gateway }) => {
    await page.goto("/?tab=me");
    await openPhoneMoreItem(page, "증권사 · 계좌");
    await page.getByTestId("public-wizard-callout").getByRole("button").click();
    const wizard = page.getByRole("dialog", { name: "처음 설정 · 증권사 키" });
    await toKeyStep(wizard);
    await expect(wizard.getByText("3 / 4 · 키 입력")).toBeVisible();
    expect(gateway.received).toEqual([]);
  });

  test("금고 입력 칸은 가로로 넘치지 않고 누를 것이 모두 44px 이상이다", async ({ page, gateway }) => {
    await page.goto("/?tab=me");
    await openPhoneMoreItem(page, "증권사 · 계좌");
    await page.getByTestId("public-wizard-callout").getByRole("button").click();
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
