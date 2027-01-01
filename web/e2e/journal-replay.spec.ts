import type { BrowserContext, Page } from "@playwright/test";
import type { Fill } from "../src/api/generated/contract/Fill";
import type { FillDay } from "../src/api/generated/contract/FillDay";
import { showDirectMeta, test } from "./fixtures/direct-app";
import { HISTORY_CLOCK_RATE, kiwoomFillsOf, openDirectJournal } from "./fixtures/journal-direct";
import type { SyntheticKiwoom } from "./fixtures/kiwoom-direct/synthetic";
import { createJournalSampleDay, setupOperatorJournalRoutes } from "./fixtures/operator/parity";
import type { SyntheticGateway } from "./fixtures/vault";
import { expect, type Scenario } from "./harness";
import { at, CODE, DATE, seedReplayScenario } from "./replay-tick-fixture";

const NOW = new Date("2026-11-26T10:30:00+09:00");
const OPEN = at(9, 0);

const fill = (orderNo: string, side: "buy" | "sell", price: number, second: number): Fill => ({
  orderNo, symbol: CODE, side, quantity: 100, price, filledAtMs: second * 1000, venue: "krx",
});

const FILLS = [fill("B1", "buy", 71_000, at(9, 0, 15)), fill("S1", "sell", 71_400, at(9, 2, 10))];

interface Rig {
  readonly page: Page;
  readonly context: BrowserContext;
  readonly scenario: Scenario;
  readonly kiwoom: SyntheticKiwoom;
  readonly gateway: SyntheticGateway;
}

async function openReplay({ page, context, scenario, kiwoom, gateway }: Rig, stored: boolean, earlier: readonly FillDay[] = []): Promise<void> {
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.clock.setSystemTime(NOW);
  gateway.engineClockRate = HISTORY_CLOCK_RATE;
  await showDirectMeta(context, gateway);
  setupOperatorJournalRoutes(scenario, createJournalSampleDay(NOW.getTime()));
  seedReplayScenario(scenario);
  if (!stored) scenario.reply(`/api/symbols/${CODE}/book-replay/days`, { body: { symbol: CODE, days: [] } });
  kiwoom.apiAnswer = kiwoomFillsOf([...earlier, { day: DATE, items: FILLS }]);
  await openDirectJournal(page, kiwoom);
  await expect(page.getByTestId("journal-detail-name")).toHaveText("삼성전자");
  await expect(page.getByTestId("journal-replay-column")).toHaveCount(0);
  await page.getByTestId("journal-replay-open").click();
}

const clock = (page: Page) => page.getByTestId("journal-replay-clock");
const chart = (page: Page) => page.getByTestId("journal-candle-chart");

async function clickFillMark(page: Page, side: "buy" | "sell"): Promise<void> {
  const box = (await chart(page).boundingBox())!;
  const rows = Array.from({ length: Math.floor(box.height / 12) }, (_, index) => box.y + index * 12 + 6);
  for (const y of side === "buy" ? rows.reverse() : rows) {
    for (let x = box.x + 8; x < box.x + box.width - 80; x += 16) {
      await page.mouse.move(x, y);
      if ((await chart(page).locator("[data-over-fill=true]").count()) === 0) continue;
      await page.mouse.click(x, y);
      return;
    }
  }
  throw new Error("차트에 체결 세모가 없습니다");
}

test("호가 복기를 누르면 산 날 장 시작에 멈춘 호가가 보이고, 매수 세모를 누르면 산 때로 옮긴다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await openReplay({ page, context, scenario, kiwoom, gateway }, true);
  const column = page.getByTestId("journal-replay-column");
  await expect(column).toHaveAttribute("data-state", "book");
  await expect(clock(page)).toHaveText("11.25 09:00:00");
  await expect(chart(page)).toHaveAttribute("data-replay-at", String(OPEN));
  await expect(column.getByTestId("journal-replay-book")).toBeVisible();
  await expect(page.getByTestId("journal-replay-holding")).toHaveText("보유 없음");

  await clickFillMark(page, "buy");
  await expect(clock(page)).toHaveText("11.25 09:00:12");
  await page.getByRole("button", { name: "다음 체결" }).click();
  await expect(clock(page)).toHaveText("11.25 09:02:07");
  await expect(page.getByTestId("journal-replay-holding")).toContainText("100주");
  await page.getByRole("button", { name: "이전 체결" }).click();
  await expect(clock(page)).toHaveText("11.25 09:00:12");

  await page.locator(".jrn-fills tbody tr").filter({ hasText: "매도" }).click();
  await expect(clock(page)).toHaveText("11.25 09:02:07");
  await expect(page.getByTestId("journal-detail-pnl")).toBeVisible();
});

test("재생과 배속, 되감기와 닫기가 한 줄에서 되고 배속은 다음에도 남는다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await openReplay({ page, context, scenario, kiwoom, gateway }, true);
  await expect(clock(page)).toHaveText("11.25 09:00:00");
  const speed = page.getByTestId("journal-replay-speed");
  await expect(speed).toHaveText("5x");
  await speed.click();
  await expect(speed).toHaveText("20x");
  const play = page.getByTestId("journal-replay-play");
  await play.click();
  await expect(play).toHaveText("❚❚ 멈춤");
  await expect(clock(page)).not.toHaveText("11.25 09:00:00");
  await play.click();
  await expect(play).toHaveText("▶ 재생");
  await page.keyboard.press("Escape");
  await expect(clock(page)).toHaveText("11.25 09:00:00");

  await page.getByTestId("journal-replay-close").click();
  await expect(page.getByTestId("journal-replay-column")).toHaveCount(0);
  await page.reload();
  await page.getByTestId("journal-replay-open").click();
  await expect(clock(page)).toHaveText("11.25 09:00:00");
  await expect(speed).toHaveText("20x");
});

test("호가 자료가 없는 날은 호가 자리 없이 봉으로 다시 본다", async ({ page, context, scenario, kiwoom, gateway }) => {
  await openReplay({ page, context, scenario, kiwoom, gateway }, false);
  await expect(page.getByTestId("journal-replay-note")).toHaveText("이날 호가 자료 없음");
  await expect(page.getByTestId("journal-replay-column")).toHaveCount(0);
  await expect(chart(page)).not.toHaveAttribute("data-replay-at", /./);
  const play = page.getByTestId("journal-replay-play");
  await expect(play).toHaveText("▶ 다시 보기");
  await page.getByRole("button", { name: "다음 체결" }).click();
  await expect(chart(page)).toHaveAttribute("data-replay-at", String(at(9, 0, 15)));
  await page.getByTestId("journal-replay-close").click();
  await expect(chart(page)).not.toHaveAttribute("data-replay-at", /./);
  await expect(page.getByTestId("journal-replay-open")).toBeVisible();
});

test("앞뒤 체결로 옮기면 날을 넘어가고, 호가 자료가 없는 날에서 있는 날로 돌아온다", async ({ page, context, scenario, kiwoom, gateway }) => {
  const dayBefore = { day: "20261124", items: [fill("B0", "buy", 70_500, at(10, 0) - 86_400), fill("S0", "sell", 70_900, at(10, 30) - 86_400)] };
  await openReplay({ page, context, scenario, kiwoom, gateway }, true, [dayBefore]);
  await expect(page.getByTestId("journal-detail-when")).toHaveText("지금까지 2번 매매");
  await expect(clock(page)).toHaveText("11.25 09:00:00");

  await page.getByRole("button", { name: "이전 체결" }).click();
  await expect(page.getByTestId("journal-replay-note")).toHaveText("이날 호가 자료 없음");
  await expect(page.getByTestId("journal-replay-column")).toHaveCount(0);

  await page.getByRole("button", { name: "다음 체결" }).click();
  await expect(page.getByTestId("journal-replay-column")).toHaveAttribute("data-state", "book");
  await expect(clock(page)).toHaveText("11.25 09:00:12");
});
