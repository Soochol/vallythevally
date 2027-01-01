import { showDirectMeta, test } from "./fixtures/direct-app";
import { kiwoomFillsOf, openDirectJournal } from "./fixtures/journal-direct";
import { createJournalSampleDay, setupOperatorJournalRoutes } from "./fixtures/operator/parity";
import { expect } from "./harness";

const TRADING_DAY_MORNING = new Date("2026-12-11T10:30:00+09:00");

test("태그를 만들고 이름을 바꾸고 지우면 고른 매매와 거르기에 바로 나오고 새로고침 뒤에도 남는다", async ({ page, context, scenario, kiwoom, gateway }) => {
  const day = createJournalSampleDay(TRADING_DAY_MORNING.getTime());
  await showDirectMeta(context, gateway);
  kiwoom.apiAnswer = kiwoomFillsOf(day.fillDays);
  setupOperatorJournalRoutes(scenario, day);
  await page.clock.setSystemTime(TRADING_DAY_MORNING);
  await page.setViewportSize({ width: 1600, height: 900 });
  await openDirectJournal(page, kiwoom);
  await expect(page.getByTestId("journal-detail-name")).toHaveText("삼성전자");

  const tags = page.getByRole("group", { name: "태그" });
  const add = page.getByTestId("journal-tag-add");
  await add.click();
  await tags.getByRole("textbox", { name: "새 태그 이름" }).fill("버릴 이름");
  await page.keyboard.press("Escape");
  await expect(tags).not.toContainText("버릴 이름");

  await add.click();
  await tags.getByRole("textbox", { name: "새 태그 이름" }).fill("상한가 추격");
  await page.keyboard.press("Enter");
  await expect(tags.getByRole("button", { name: "#상한가 추격" })).toHaveAttribute("aria-pressed", "true");

  await tags.getByRole("button", { name: "#상한가 추격" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "이름 바꾸기" }).click();
  const rename = tags.getByRole("textbox", { name: "#상한가 추격 이름 바꾸기" });
  await rename.fill("눌림목");
  await page.keyboard.press("Enter");
  await expect(rename).toHaveAttribute("aria-invalid", "true");
  await rename.fill("상따");
  await page.keyboard.press("Enter");
  await expect(tags.getByRole("button", { name: "#상따" })).toHaveAttribute("aria-pressed", "true");

  await tags.getByRole("button", { name: "#스윙" }).click({ button: "right" });
  await page.getByRole("menuitem", { name: "지우기" }).click();
  await expect(tags.getByRole("button", { name: "#스윙" })).toHaveCount(0);

  await expect.poll(() => JSON.stringify(scenario.publicMode.documents.body("settings", "main") ?? null)).toContain("상따");
  await page.reload();
  await expect(tags.getByRole("button", { name: "#상따" })).toHaveAttribute("aria-pressed", "true");
  await expect(tags.getByRole("button", { name: "#스윙" })).toHaveCount(0);
  await page.getByRole("combobox", { name: "태그 거르기" }).click();
  await page.getByRole("menuitemradio", { name: "#상따" }).click();
  await expect(page.getByTestId("journal-round-row")).toHaveCount(1);
  await expect(page.getByTestId("journal-round-row")).toContainText("#상따");
});
