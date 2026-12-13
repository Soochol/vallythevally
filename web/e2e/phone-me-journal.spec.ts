import { showDirectMeta, storeVaultKey, test } from "./fixtures/direct-app";
import { fillDaysAsked } from "./fixtures/journal-direct";
import { ACCOUNT, KEY_ONE } from "./fixtures/vault-engine";
import { expect } from "./harness";
import { expectNoHorizontalScroll, expectTouchTargets, PHONE, PHONE_LANDSCAPE } from "./phone";

test.use({ clockStart: "20261127103000" });

for (const [name, device] of [["세로 390×844", PHONE], ["가로 844×390", PHONE_LANDSCAPE]] as const) {
  test.describe(`폰 일지 구획 (${name})`, () => {
    test.use(device);

    test(`${name}에서 공개 모드 일지 구획은 개인 엔진에 연결돼 있어도 막힘을 보이고 체결 조회를 보내지 않는다`, async ({ page, context, kiwoom, gateway }) => {
      await showDirectMeta(context, gateway);
      kiwoom.accounts = { [KEY_ONE.appKey]: ACCOUNT };

      await page.goto("/?tab=me&section=journal");
      await storeVaultKey(page, KEY_ONE);
      await page.reload();
      await expect.poll(() => kiwoom.liveSockets().length).toBeGreaterThan(0);
      const journal = page.locator("[data-phone-pane='me']").getByTestId("phone-me-journal-section");
      await expect(journal).toContainText("이 기기에서는 일지를 볼 수 없습니다");
      await expect(journal.getByTestId("journal-candle-chart")).toHaveCount(0);
      expect(fillDaysAsked(kiwoom)).toEqual([]);

      await expectTouchTargets(page);
      await expectNoHorizontalScroll(page);
    });
  });
}
