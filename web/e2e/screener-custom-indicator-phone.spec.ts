import { readyStatus } from "./fixtures/screener";
import { BREAKOUT, breakoutScreen, indicatorLibrary, signalledResult } from "./fixtures/screener-custom-indicator";
import { openPhoneMoreItem } from "./phone";
import { expect, test } from "./screener-harness";
import { panel, rows } from "./screener-page";

test.use({ viewport: { width: 390, height: 844 } });

test("휴대폰에서도 내 지표 조건식의 결과와 문장을 보인다", async ({ scenario, screener, page }) => {
  indicatorLibrary(scenario, BREAKOUT);
  scenario.documents.saveScreens({ screens: [breakoutScreen()], revision: 1 });
  screener.showStatus(readyStatus());
  screener.showResult(signalledResult());
  await page.goto("/chart?screen=home");
  await openPhoneMoreItem(page, "스크리너");

  await expect(rows(page)).toHaveCount(1);
  await page.getByRole("tablist", { name: "스크리너 하단 메뉴" }).getByRole("tab", { name: "조건", exact: true }).click();
  const condition = panel(page).getByTestId("phone-screener-cond-item");
  await expect(condition).toContainText(BREAKOUT.name);
  await expect(condition).toContainText("3봉 이내에 매수신호 맞은");

  await condition.click();
  await expect(page.getByRole("combobox", { name: "조건 1 값" })).toHaveAttribute("data-value", "variable:매수신호");
  await expect(page.getByRole("button", { name: /지표 코드 보기/ })).toHaveCount(0);
});
