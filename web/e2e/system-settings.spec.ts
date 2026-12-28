import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Page } from "@playwright/test";
import { cell, expect, test } from "./harness";
import { openPhoneSettings } from "./phone";
import { CONNECTED_KIWOOM, DEFAULT_SYSTEM_SETTINGS } from "./fixtures/scenario";
import { readyStatus } from "./fixtures/screener";
import { EMPTY_REFETCH_STATUS } from "../src/lib/screener";
import type { ScreenerStatus } from "../src/api/generated/ScreenerStatus";
import { accountMenuButton, openSystemSettings } from "./system-menu";

const dialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const menu = (page: Page, name: string) => dialog(page).getByRole("tab", { name: new RegExp(`^${name}`) });
const connectionSentence = /실시간 연결됨|(?:장 마감|휴장): 체결 없음/;
const noHorizontalScroll = (page: Page) => expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);

async function openDesktop(page: Page) {
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

test("위 막대 단추로 열면 키움 연결이 선택돼 있고 Esc로 닫힌다", async ({ page }) => {
  await openDesktop(page);
  await expect(dialog(page)).toHaveCount(0);
  await openSystemSettings(page);
  await expect(dialog(page)).toBeVisible();
  await expect(menu(page, "증권사 · 계좌")).toHaveAttribute("aria-selected", "true");
  await expect(dialog(page).getByRole("tabpanel")).toContainText("키 1로 시세를 받습니다");
  await expect(dialog(page).getByRole("tablist")).toHaveAttribute("aria-orientation", "vertical");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);
});

test("상태 줄의 연결 문장, Alt+쉼표, 명령 찾기로도 열린다", async ({ page }) => {
  await openDesktop(page);
  await page.locator("footer").last().getByRole("button", { name: connectionSentence }).click();
  await expect(menu(page, "증권사 · 계좌")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);

  await page.keyboard.press("Alt+Comma");
  await expect(dialog(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog(page)).toHaveCount(0);

  await page.keyboard.press("/");
  await page.getByRole("combobox", { name: "종목 검색" }).fill(">시스템 설정");
  await page.getByRole("option", { name: /시스템 설정/ }).click();
  await expect(dialog(page)).toBeVisible();
});

test("방향키와 Home·End로 메뉴를 옮기고 준비 중 메뉴는 고를 수 없다", async ({ page }) => {
  await openDesktop(page);
  await openSystemSettings(page);
  await expect(menu(page, "알림 · 텔레그램")).toBeDisabled();
  await expect(menu(page, "알림 · 텔레그램")).toContainText("준비 중");
  await expect(menu(page, "증권사 · 계좌")).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(menu(page, "단축키")).toBeFocused();
  await expect(menu(page, "단축키")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Home");
  await expect(menu(page, "화면")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu(page, "소리")).toBeFocused();
  await page.keyboard.press("End");
  await expect(menu(page, "정보")).toBeFocused();
});

test("화면·데이터·정보는 서버 설정 값을 읽기 전용으로 보인다", async ({ page }) => {
  await openDesktop(page);
  await openSystemSettings(page);
  const panel = dialog(page).getByRole("tabpanel");
  await menu(page, "화면").click();
  await expect(panel).toContainText(DEFAULT_SYSTEM_SETTINGS.bind);
  await expect(panel).toContainText("증권사 서버");
  await expect(panel).not.toContainText(/키움|kiwoom/i);
  await menu(page, "데이터 · 저장소").click();
  await expect(panel).toContainText(DEFAULT_SYSTEM_SETTINGS.dbPath);
  await expect(panel).toContainText(DEFAULT_SYSTEM_SETTINGS.keyPath);
  await expect(panel).toContainText(DEFAULT_SYSTEM_SETTINGS.financialDbPath);
  await expect(panel).toContainText(DEFAULT_SYSTEM_SETTINGS.hogaDataDir!);
  await expect(panel).toContainText("미설정");
  await expect(panel).not.toContainText("OpenDART");
  await menu(page, "정보").click();
  await expect(panel).toContainText(DEFAULT_SYSTEM_SETTINGS.serverVersion);
  await expect(panel.locator("input, textarea, select")).toHaveCount(0);
});

test("데이터 · 저장소 탭에서 KRX 일봉 저장소 상태와 수동 업데이트를 수행한다", async ({ page, scenario }) => {
  let current: ScreenerStatus = {
    ...readyStatus(),
    needDay: "2026-11-06",
    todayAvailable: false,
    fullHistory: { done: 4, total: 10 },
    unconfirmed: 1,
    refetch: {
      ...EMPTY_REFETCH_STATUS,
      persistentMismatchCount: 1,
      persistentMismatches: [
        { symbol: "110030", name: "가상분할", observedDay: "2026-11-06", basePrice: 100, storedClose: 200, attempts: 1, lastCheckedAt: 1_762_420_000 },
      ],
    },
  };
  let updateCalls = 0;
  scenario.on("/api/screener/status", () => ({ body: current }));
  scenario.on("/api/screener/update", () => {
    updateCalls += 1;
    current = { ...readyStatus(), lastDay: "2026-11-06", needDay: "2026-11-06", todayAvailable: false };
    return { body: current };
  });

  await openDesktop(page);
  await openSystemSettings(page);
  await menu(page, "데이터 · 저장소").click();

  const storage = dialog(page).getByRole("region", { name: "KRX 일봉 저장소" });
  await expect(storage).toContainText("KRX 일봉 · 11-06(금)까지");
  await expect(storage).toContainText("확정 일봉 20:00 뒤 적재");
  await expect(storage).not.toContainText("당일 봉은 20:00 뒤에 받습니다");
  await expect(storage).toContainText("과거 이력 4/10종목");
  await expect(storage).toContainText("확인 안 됨 1종목 (불일치 지속 1종목)");

  await storage.getByRole("button", { name: "업데이트", exact: true }).click();
  await expect.poll(() => updateCalls).toBe(1);
  await expect(storage).toContainText("전체 10종목 완료");
  await expect(storage).not.toContainText("불일치 지속");
});

test("연결 상태 메시지가 오면 상태 점과 문장이 바뀐다", async ({ page, scenario }) => {
  await openDesktop(page);
  await openSystemSettings(page);
  const dot = menu(page, "증권사 · 계좌").locator(".conn-dot");
  await expect(dot).toHaveAttribute("data-tone", "mint");
  scenario.live.link({ ...scenario.live.kiwoomLink, state: "failed", problem: "authBlocked8050", message: "키움이 지정단말기 인증을 거절했습니다" });
  await expect(dot).toHaveAttribute("data-tone", "red");
  await expect(dialog(page).getByRole("tabpanel")).toContainText("키움이 지정단말기 인증을 거절했습니다");
});

test("열린 채 창이 좁아져도 초점이 창 안에 남고 내용 칸에 이름이 있다", async ({ page }) => {
  await openDesktop(page);
  await openSystemSettings(page);
  await menu(page, "화면").click();
  await expect(menu(page, "화면")).toBeFocused();
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(dialog(page).getByRole("heading", { name: "화면", exact: true })).toBeFocused();
  await expect(dialog(page).getByRole("tabpanel", { name: "화면" })).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(menu(page, "화면")).toBeFocused();
});

test("위 막대는 좁은 데스크톱 폭에서도 가로로 스크롤되지 않는다", async ({ page }) => {
  await openDesktop(page);
  for (const width of [768, 800, 831, 832, 833, 896, 1023, 1024, 1025, 1152, 1279, 1280, 1281, 1360]) {
    await page.setViewportSize({ width, height: 700 });
    await expect(accountMenuButton(page)).toBeVisible();
    const bar = page.getByRole("toolbar", { name: "차트 도구 막대" });
    expect(await bar.evaluate((el) => el.scrollWidth - el.clientWidth), `${width}px`).toBe(0);
  }
});

test("메뉴와 내용은 나란한 두 물방울이고 그 사이를 눌러도 닫힌다", async ({ page }) => {
  await openDesktop(page);
  await openSystemSettings(page);
  const nav = (await dialog(page).getByRole("navigation", { name: "시스템 설정 메뉴" }).boundingBox())!;
  const pane = (await dialog(page).getByRole("tabpanel").boundingBox())!;
  expect(Math.round(pane.x - nav.x - nav.width)).toBe(10);
  expect(Math.round(pane.y)).toBe(Math.round(nav.y));
  expect(nav.height).toBeLessThan(pane.height);
  await page.mouse.click(nav.x + nav.width / 2, nav.y + nav.height + 40);
  await expect(dialog(page)).toHaveCount(0);
});

test("목록 밀도 막대를 가리키면 뒤 화면이 먼저 바뀌고 벗어나면 돌아오며 누르면 정해진다", async ({ page }) => {
  await openDesktop(page);
  await openSystemSettings(page);
  await menu(page, "화면").click();
  const root = page.locator("html");
  const slider = dialog(page).getByRole("slider", { name: "목록 밀도", exact: true });
  const bars = (await slider.boundingBox())!;
  const overStep = (step: number) => page.mouse.move(bars.x + (bars.width * (step - 0.5)) / 6, bars.y + bars.height / 2);
  await overStep(6);
  await expect(root).toHaveAttribute("data-density", "spacious");
  await expect(slider).toHaveValue("4");
  await page.mouse.move(bars.x + bars.width / 2, bars.y + bars.height + 200);
  await expect(root).toHaveAttribute("data-density", "compact");
  for (const step of [2, 6, 1]) {
    await overStep(step);
    await page.mouse.down();
    await page.mouse.up();
    await expect(slider).toHaveValue(String(step));
  }
  await page.mouse.move(bars.x + bars.width / 2, bars.y + bars.height + 200);
  await expect(root).toHaveAttribute("data-density", "nano");
});

test("1440×900 화면", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openDesktop(page);
  await openSystemSettings(page);
  await expect(dialog(page).getByRole("tabpanel")).toContainText("키 1로 시세를 받습니다");
  if (process.env.VALLY_E2E_SCREENSHOTS === "1") { await mkdir(path.resolve("../target/ux-screens"), { recursive: true }); await page.screenshot({ path: path.resolve("../target/ux-screens/system-settings-1440x900.png") }); }
  const box = await dialog(page).boundingBox();
  expect(Math.round(box!.width)).toBe(940);
  expect(Math.round(box!.height)).toBe(584);
  expect(Math.round((await menu(page, "증권사 · 계좌").boundingBox())!.width)).toBeLessThanOrEqual(208);
});

test.describe("360px 폭", () => {
  test.use({ viewport: { width: 360, height: 800 } });

  test("목록 → 내용 → 목록이 되고 초점이 돌아오며 가로 스크롤이 없다", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("[data-phone-pane='home']")).toBeVisible();
    await openPhoneSettings(page, "화면 설정");
    await expect(dialog(page)).toBeVisible();
    await dialog(page).getByRole("button", { name: "시스템 설정 목록으로" }).click();
    await expect(dialog(page).getByRole("tabpanel")).toHaveCount(0);
    await expect(menu(page, "화면")).toBeVisible();
    await expect(menu(page, "단축키")).toHaveCount(0);
    await expect(menu(page, "데이터 · 저장소")).toHaveCount(0);
    await expect(menu(page, "정보")).toHaveCount(0);
    expect((await menu(page, "화면").boundingBox())!.height).toBe(48);
    await noHorizontalScroll(page);
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") { await mkdir(path.resolve("../target/ux-screens"), { recursive: true }); await page.screenshot({ path: path.resolve("../target/ux-screens/system-settings-360x800-list.png") }); }

    await menu(page, "화면").click();
    const panel = dialog(page).getByRole("tabpanel");
    await expect(panel).toContainText("밀도와 색상 모드는 이 브라우저에, 호가 간격은 계정에 저장합니다");
    await expect(panel).not.toContainText("화면 배율");
    await expect(panel).not.toContainText("서버 설정 · 읽기 전용");
    await expect(panel).not.toContainText(DEFAULT_SYSTEM_SETTINGS.bind);
    await expect(menu(page, "화면")).toHaveCount(0);
    await expect(panel.getByRole("heading", { name: "화면", exact: true })).toBeFocused();
    await noHorizontalScroll(page);
    if (process.env.VALLY_E2E_SCREENSHOTS === "1") await page.screenshot({ path: path.resolve("../target/ux-screens/system-settings-360x800-content.png") });

    await dialog(page).getByRole("button", { name: "시스템 설정 목록으로" }).click();
    await expect(menu(page, "화면")).toBeFocused();
    await expect(dialog(page).getByRole("tabpanel")).toHaveCount(0);
    await noHorizontalScroll(page);
  });

  test("상태 줄로 열면 목록을 건너뛰고 키움 연결 내용이 바로 보인다", async ({ page, scenario }) => {
    scenario.live.kiwoomLink = { ...CONNECTED_KIWOOM, state: "disconnected", message: "연결 안 됨" };
    scenario.live.status({ realtime: "notConnected", since: Math.floor(scenario.now / 1000), backfilling: false });
    await page.goto("/chart?symbol=005930");
    await expect(cell(page)).toBeVisible();
    await page.getByTestId("phone-stock-header").getByRole("status").getByRole("button").first().click();
    await expect(dialog(page).getByRole("heading", { name: "증권사 · 계좌" })).toBeFocused();
    await expect(dialog(page).getByRole("tabpanel")).toBeVisible();
    await noHorizontalScroll(page);
  });
});
