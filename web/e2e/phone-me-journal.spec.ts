import { seedVaultKeys, showDirectMeta, test } from "./fixtures/direct-app";
import { fillDaysAsked } from "./fixtures/journal-direct";
import { ACCOUNT, KEY_ONE } from "./fixtures/vault-engine";
import { expect } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE, PHONE_LANDSCAPE } from "./phone";

test.use({ clockStart: "20261127103000" });

for (const [name, device] of [["세로 390×844", PHONE], ["가로 844×390", PHONE_LANDSCAPE]] as const) {
  test.describe(`계정·설정 평탄 목록 (${name})`, () => {
    test.use(device);

    test(`${name}에서 옛 ?tab=me&section=journal 주소는 평탄 설정 목록을 보이고 체결 조회를 보내지 않는다`, async ({ page, context, kiwoom, gateway }) => {
      await showDirectMeta(context, gateway);
      kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };

      await seedVaultKeys(page, [KEY_ONE]);
      await page.goto("/?tab=me&section=journal");
      await expect.poll(() => kiwoom.liveSockets().length).toBeGreaterThan(0);
      const mePane = page.locator("[data-phone-pane='me']");
      await expect(mePane).toBeVisible();
      await expect(mePane.getByTestId("phone-me-screen")).toHaveAttribute("data-me-view", "list");
      await expect(mePane.getByRole("tablist")).toHaveCount(0);
      await expect(mePane.getByTestId("phone-me-journal-section")).toHaveCount(0);
      expect(fillDaysAsked(kiwoom)).toEqual([]);

      await expectTouchTargets(page);
      await expectNoHorizontalScroll(page);
    });
  });
}
