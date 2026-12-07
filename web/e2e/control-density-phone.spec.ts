import type { Page } from "@playwright/test";
import type { OrderBook } from "../src/api/generated/OrderBook";
import { DENSITY_STORAGE_KEY } from "../src/persist/density";
import { highResult, readyStatus, screenerScenario } from "./fixtures/screener";
import { cell, DEFAULT_LAYOUT_ID, expect, type Scenario, test, withFirstChart } from "./harness";
import { FUNDAMENTAL_FIGURES, pinQuote } from "./order-window";
import { expectNoHorizontalScroll, expectTouchTargets, openPhoneMoreItem, PHONE, PHONE_LANDSCAPE } from "./phone";

const CODES = ["005930", "000660", "035420"];
const settingsDialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });

function bookSnapshot(base: number): OrderBook {
  return {
    symbol: "005930",
    asks: Array.from({ length: 10 }, (_, i) => ({ price: base + 100 * (i + 1), quantity: 10 + i })),
    bids: Array.from({ length: 10 }, (_, i) => ({ price: base - 100 * i, quantity: 20 + i })),
    totalAskQuantity: 1000,
    totalBidQuantity: 3000,
    afterHoursAskQuantity: null,
    afterHoursBidQuantity: null,
    bookTime: null,
    expected: null,
  };
}

function seedWorkspace(scenario: Scenario) {
  scenario.documents.saveWatchlists({ revision: 100, lists: [{ id: "all", name: "기본", symbols: CODES }] });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/fundamentals", { body: { symbol: "005930", upperLimit: 91000, lowerLimit: 49000, ...FUNDAMENTAL_FIGURES } });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/order-book", { body: bookSnapshot(70000) });
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 } });
  pinQuote(scenario, "005930", 70000, 1000);
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  const chartSettings = {
    v: 2,
    style: "candle",
    scale: "normal",
    indicators: [
      { id: "m20", spec: { kind: "ma", method: "sma", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-2"], width: 1 } },
    ],
    compare: [],
    panels: [],
  };
  const updated = withFirstChart(layout, { symbol: "005930", venue: "combined", period: "D", chartSettings });
  scenario.documents.saveLayout({ ...layout, windows: updated, placement: {}, revision: layout.revision + 1 });
}

async function openPhoneWithMicro(page: Page, path: string) {
  await page.addInitScript((key) => {
    localStorage.setItem(key, "micro");
  }, DENSITY_STORAGE_KEY);
  await page.goto(path);
  await expect(page.locator("html")).toHaveAttribute("data-density", "micro");
}

test.describe("390×844 폰 셸", () => {
  test.use(PHONE);

  test("micro 밀도가 저장되어 있어도 폰 시스템 설정 계좌(8050 확인·스위치·추가 입력·SecretField)·일반·단축키 터치 대상이 44px 이상이다", async ({ scenario, page }) => {
    seedWorkspace(scenario);
    scenario.live.kiwoomLink = {
      ...scenario.live.kiwoomLink,
      state: "failed",
      problem: "authBlocked8050",
      message: "지정단말기 인증 거절(8050)",
      retryAt: null,
      needsAcknowledgement: true,
      registeredIp: { ip: "203.0.113.7", at: 1 },
    };
    await openPhoneWithMicro(page, "/?tab=me");
    await expect(page.locator("[data-phone-pane='me']")).toBeVisible();

    await openPhoneMoreItem(page, "증권사 · 계좌");
    await expect(settingsDialog(page)).toBeVisible();
    const confirmCheckbox = settingsDialog(page).getByRole("checkbox", { name: /공인 IP를 등록했습니다/ });
    await expect(confirmCheckbox).toBeVisible();
    const confirmOverflow = await settingsDialog(page).locator(".sys-confirm-row").first().evaluate((row) => {
      const card = row.closest("section")!;
      return Math.round(row.getBoundingClientRect().left - card.getBoundingClientRect().left);
    });
    expect(confirmOverflow).toBeGreaterThanOrEqual(0);
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    const keyRowToggle = settingsDialog(page).locator("section[aria-label='계좌 목록'] ul button").first();
    if (await keyRowToggle.isVisible()) {
      await keyRowToggle.click();
      const orderSwitch = settingsDialog(page).getByRole("switch", { name: "주문 사용" });
      if (await orderSwitch.isVisible()) {
        const switchBox = await orderSwitch.boundingBox();
        expect(Math.round(switchBox!.height)).toBeGreaterThanOrEqual(44);
      }
    }

    const addBtn = settingsDialog(page).getByRole("button", { name: /계좌 연결 더하기/ });
    if (await addBtn.isVisible()) {
      await addBtn.click();
      const brokerChoice = settingsDialog(page).getByRole("group", { name: "증권사 고르기" }).getByRole("button").first();
      if (await brokerChoice.isVisible()) await brokerChoice.click();
    }
    const secretCell = settingsDialog(page).locator(".ui-field-cell").first();
    await expect(secretCell).toBeVisible();
    const secretFit = await secretCell.evaluate((wrap) => {
      const input = wrap.querySelector<HTMLElement>(".ui-field")!.getBoundingClientRect();
      const buttons = [...wrap.querySelectorAll<HTMLElement>(".ui-field-actions button")].map((b) => b.getBoundingClientRect());
      return {
        inputH: Math.round(input.height),
        minButtonTopDelta: Math.round(Math.min(...buttons.map((b) => b.top - input.top))),
        minButtonBottomDelta: Math.round(Math.min(...buttons.map((b) => input.bottom - b.bottom))),
      };
    });
    expect(secretFit.inputH).toBeGreaterThanOrEqual(44);
    expect(secretFit.minButtonTopDelta).toBeGreaterThanOrEqual(0);
    expect(secretFit.minButtonBottomDelta).toBeGreaterThanOrEqual(0);
    await expectTouchTargets(page);

    await settingsDialog(page).getByRole("button", { name: "시스템 설정 목록으로", exact: true }).click();
    await settingsDialog(page).getByRole("tab", { name: /^일반/ }).click();
    const resetBtn = settingsDialog(page).getByRole("button", { name: "기본값", exact: true });
    await expect(resetBtn).toBeEnabled();
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    await settingsDialog(page).getByRole("button", { name: "시스템 설정 목록으로", exact: true }).click();
    await settingsDialog(page).getByRole("tab", { name: /^단축키/ }).click();
    const shortcutInput = settingsDialog(page).locator(".ui-field").first();
    await expect(shortcutInput).toBeVisible();
    expect(Math.round((await shortcutInput.boundingBox())!.height)).toBeGreaterThanOrEqual(44);
    await expectTouchTargets(page);
  });

  test("micro 밀도가 저장되어 있어도 폰 지표 시트 터치 대상이 44px 이상이다", async ({ scenario, page }) => {
    seedWorkspace(scenario);
    await openPhoneWithMicro(page, "/?screen=stock&code=005930");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");

    await cell(page).getByRole("button", { name: /^지표 / }).click();
    await cell(page).getByRole("button", { name: "이동평균 단순 5 설정 열기", exact: true }).click();
    const indDialog = page.getByRole("dialog", { name: "지표 더하기", exact: true });
    await expect(indDialog).toBeVisible();
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
  });

  test("micro 밀도가 저장되어 있어도 폰 관심종목·스크리너 열 팝오버·조건식 편집·확인 다이얼로그 터치 대상이 44px 이상이다", async ({ scenario, page }) => {
    seedWorkspace(scenario);
    screenerScenario(scenario, { status: readyStatus(), result: highResult() });
    scenario.documents.saveScreens({
      revision: 1,
      screens: [{ id: "phone-col", name: "기본 식", markets: [], exclude: [], conditions: [{ kind: "new_high", period: "D", field: "close", n: 1, recentBars: 1 }] }],
    });
    await openPhoneWithMicro(page, "/?tab=watch");

    await expect(page.locator("section[aria-label='관심종목']")).toContainText("삼성전자");
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);

    await openPhoneMoreItem(page, "스크리너");
    const screener = page.locator("aside[aria-label='스크리너']");
    await expect(screener).toBeVisible();
    await screener.getByRole("button", { name: /실행/ }).click();
    const screenerColBtn = screener.getByRole("button", { name: "스크리너 열 설정", exact: true });
    await expect(screenerColBtn).toBeVisible();
    await screenerColBtn.click();
    const screenerPop = page.getByRole("dialog", { name: "스크리너 열 설정", exact: true });
    await expect(screenerPop).toBeVisible();
    await screenerPop.getByRole("checkbox").first().click();
    await expect(screenerPop.getByRole("button", { name: "기본으로", exact: true })).toBeVisible();
    await expectTouchTargets(page);
    await expectNoHorizontalScroll(page);
    await page.keyboard.press("Escape");

    await screener.getByRole("button", { name: "편집", exact: true }).click();
    const screenDialog = page.getByRole("dialog", { name: "조건식 편집", exact: true });
    await expect(screenDialog).toBeVisible();
    await expectTouchTargets(page);

    await screenDialog.getByRole("button", { name: "삭제", exact: true }).click();
    const confirmDialog = page.getByRole("dialog").last();
    await expect(confirmDialog).toBeVisible();
    const confirmBtnHeights = await confirmDialog.locator(".ui-dialog-foot button").evaluateAll((buttons) =>
      buttons.map((button) => Math.round(button.getBoundingClientRect().height)),
    );
    expect(confirmBtnHeights.length).toBeGreaterThanOrEqual(2);
    for (const height of confirmBtnHeights) {
      expect(height).toBeGreaterThanOrEqual(44);
    }
    await expectTouchTargets(page);
  });

  test("bento와 editorial 모두에서 390×844 폰 /market 탭 버튼이 44px 터치 하한과 가로 클리핑 없음을 지킨다", async ({ scenario, page }) => {
    seedWorkspace(scenario);
    await openPhoneWithMicro(page, "/market");
    const mkTabs = page.locator(".mk-tabs button");
    await expect(mkTabs.first()).toBeVisible();

    for (const style of ["bento", "editorial"] as const) {
      await page.evaluate((value) => {
        document.documentElement.dataset.style = value;
      }, style);
      const metrics = await page.locator(".mk-tabs").evaluate((list) => {
        const listStyle = getComputedStyle(list);
        const buttons = [...list.querySelectorAll<HTMLElement>("button")].map((button) => ({
          text: (button.textContent ?? "").trim(),
          height: Math.round(button.getBoundingClientRect().height),
          clientWidth: button.clientWidth,
          scrollWidth: button.scrollWidth,
        }));
        return {
          padLeft: parseFloat(listStyle.paddingLeft),
          padRight: parseFloat(listStyle.paddingRight),
          buttons,
        };
      });
      expect(metrics.padLeft, style).toBe(0);
      expect(metrics.padRight, style).toBe(0);
      expect(metrics.buttons.length, style).toBeGreaterThanOrEqual(4);
      for (const button of metrics.buttons) {
        expect(button.height, `${style}:${button.text}`).toBeGreaterThanOrEqual(44);
        expect(button.scrollWidth, `${style}:${button.text}`).toBeLessThanOrEqual(button.clientWidth);
      }
    }
  });
});

test.describe("844×390 가로 폰 셸", () => {
  test.use(PHONE_LANDSCAPE);

  test("가로 폰 단축키 탭에서 .sys-sticky-head가 가로로 넘치지 않는다", async ({ scenario, page }) => {
    seedWorkspace(scenario);
    await openPhoneWithMicro(page, "/?tab=me");
    await expect(page.locator("[data-phone-pane='me']")).toBeVisible();

    await openPhoneMoreItem(page, "증권사 · 계좌");
    await expect(settingsDialog(page)).toBeVisible();
    await settingsDialog(page).getByRole("button", { name: "시스템 설정 목록으로", exact: true }).click();
    await settingsDialog(page).getByRole("tab", { name: /^단축키/ }).click();
    await expect(settingsDialog(page).locator(".sys-sticky-head")).toBeVisible();

    const scrollCheck = await settingsDialog(page).locator(".sys-body").evaluate((el) => ({
      scrollWidth: el.scrollWidth,
      clientWidth: el.clientWidth,
    }));
    expect(scrollCheck.scrollWidth).toBeLessThanOrEqual(scrollCheck.clientWidth);
    await expectNoHorizontalScroll(page);
  });
});
