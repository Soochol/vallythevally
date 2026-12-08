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

test.describe("휴대폰", () => {
  test.use(PHONE);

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
