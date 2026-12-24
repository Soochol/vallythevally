import type { Locator, Page } from "@playwright/test";
import type { SeriesKey } from "../src/api/bars";
import type { Layout } from "../src/api/generated/Layout";
import { selectMinute } from "./select-option";
import {
  cell,
  chartOf,
  chartPeriods,
  DEFAULT_LAYOUT_ID,
  expect,
  openChart,
  pickDesktopVenue,
  pollSaved,
  reloadChart,
  test,
} from "./harness";

const KST_OFFSET_SEC = 9 * 3600;
const DAY_SEC = 86_400;

function recordBarRequests(page: Page): SeriesKey[] {
  const seen: SeriesKey[] = [];
  page.on("request", (req) => {
    const url = new URL(req.url());
    if (url.pathname !== "/api/bars") return;
    const q = url.searchParams;
    seen.push({
      symbol: q.get("symbol")!,
      venue: q.get("venue") as SeriesKey["venue"],
      period: q.get("period") as SeriesKey["period"],
    });
  });
  return seen;
}

async function expectAlignedLongMinuteBars(
  page: Page,
  requested: SeriesKey[],
  label: string,
  series: SeriesKey,
  periodSeconds: number,
) {
  await expect(cell(page)).toHaveAttribute("aria-label", `칸 1: ${label}`);
  await pollSaved(() => requested.at(-1), { message: `${label}의 마지막 봉 요청` }).toEqual(series);
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const chart = chartOf(cell(page));
  await expect(chart).not.toHaveAttribute("data-bar-count", "0");
  const lastT = Number(await chart.getAttribute("data-last-bar-t"));
  const kstTod = (((lastT + KST_OFFSET_SEC) % DAY_SEC) + DAY_SEC) % DAY_SEC;
  expect(kstTod % periodSeconds).toBe(0);
}

async function chooseMinute(group: Locator, label: "120분" | "240분") {
  const minutes = group.getByRole("button", { name: "분봉", exact: true });
  await selectMinute(minutes, { label });
  await expect(minutes).toHaveAttribute("data-value", label.replace("분", "m"));
  await expect(minutes).toHaveText(label);
  expect(await minutes.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
}

test.describe("데스크톱 120분·240분", () => {
  test("분봉 메뉴에 120분(8)·240분(9)이 잘림 없이 보이고 주식 거래소별·지수로 봉을 그린다", async ({ page }) => {
    const requested = recordBarRequests(page);
    await openChart(page, "/chart?symbol=005930");
    await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 통합 일");

    const periods = chartPeriods(page);
    const minuteBtn = periods.getByRole("button", { name: "분봉", exact: true });
    await minuteBtn.click();
    await minuteBtn.click();
    const menu = page.getByRole("menu", { name: "분봉", exact: true });
    await expect(menu).toBeVisible();
    const item120 = menu.getByRole("menuitemradio", { name: "120분", exact: true });
    const item240 = menu.getByRole("menuitemradio", { name: "240분", exact: true });
    await expect(item120).toHaveAttribute("aria-keyshortcuts", "8");
    await expect(item240).toHaveAttribute("aria-keyshortcuts", "9");
    expect(await menu.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    expect(await item120.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(await item240.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    await item120.click();
    await expectAlignedLongMinuteBars(page, requested, "삼성전자 통합 120분", { symbol: "005930", venue: "combined", period: "120m" }, 7_200);
    expect(await minuteBtn.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

    await pickDesktopVenue(page, "KRX");
    await expectAlignedLongMinuteBars(page, requested, "삼성전자 KRX 120분", { symbol: "005930", venue: "krx", period: "120m" }, 7_200);
    await pickDesktopVenue(page, "NXT");
    await expectAlignedLongMinuteBars(page, requested, "삼성전자 NXT 120분", { symbol: "005930", venue: "nxt", period: "120m" }, 7_200);

    await chooseMinute(periods, "240분");
    await expectAlignedLongMinuteBars(page, requested, "삼성전자 NXT 240분", { symbol: "005930", venue: "nxt", period: "240m" }, 14_400);
    await pickDesktopVenue(page, "KRX");
    await expectAlignedLongMinuteBars(page, requested, "삼성전자 KRX 240분", { symbol: "005930", venue: "krx", period: "240m" }, 14_400);
    await pickDesktopVenue(page, "통합");
    await expectAlignedLongMinuteBars(page, requested, "삼성전자 통합 240분", { symbol: "005930", venue: "combined", period: "240m" }, 14_400);

    await page.keyboard.press("Digit7");
    await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 통합 60분");
    await page.keyboard.press("BracketRight");
    await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 통합 120분");
    await page.keyboard.press("BracketRight");
    await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 통합 240분");
    await page.keyboard.press("BracketRight");
    await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 통합 일");
    await page.keyboard.press("Digit8");
    await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 통합 120분");
    await page.keyboard.press("Digit9");
    await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 통합 240분");
  });

  test("지수도 120분봉·240분봉으로 그린다", async ({ page }) => {
    const requested = recordBarRequests(page);
    await openChart(page, "/chart?symbol=IDX:001&period=120m");
    await expectAlignedLongMinuteBars(page, requested, "코스피 120분", { symbol: "IDX:001", venue: null, period: "120m" }, 7_200);
    await chooseMinute(chartPeriods(page), "240분");
    await expectAlignedLongMinuteBars(page, requested, "코스피 240분", { symbol: "IDX:001", venue: null, period: "240m" }, 14_400);
  });

  for (const [period, label, spanSec] of [
    ["120m", "120분", 7_200],
    ["240m", "240분", 14_400],
  ] as const) {
    test(`${label}을 고른 레이아웃은 새로고침 뒤에도 유지된다`, async ({ page }) => {
      const requested = recordBarRequests(page);
      await openChart(page, "/chart?symbol=005930");
      await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 통합 일");
      await chooseMinute(chartPeriods(page), label);
      await expectAlignedLongMinuteBars(page, requested, `삼성전자 통합 ${label}`, { symbol: "005930", venue: "combined", period }, spanSec);

      await expect.poll(() =>
        page.evaluate((layoutId) => {
          const raw = localStorage.getItem(`vv.layout.draft.${layoutId}`);
          if (!raw) return null;
          const draft = JSON.parse(raw) as { body?: string };
          const parsed = draft.body ? (JSON.parse(draft.body) as Layout) : null;
          return parsed?.windows.find((w) => w.kind === "chart")?.period ?? null;
        }, DEFAULT_LAYOUT_ID),
      ).toBe(period);

      requested.length = 0;
      await reloadChart(page);
      await expectAlignedLongMinuteBars(page, requested, `삼성전자 통합 ${label}`, { symbol: "005930", venue: "combined", period }, spanSec);
      await expect(chartPeriods(page).getByRole("button", { name: "분봉", exact: true })).toHaveAttribute("data-value", period);
    });
  }
});

test.describe("휴대폰 390px 120분·240분", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("분봉 선택기에서 120분·240분을 잘림 없이 고르고 봉을 그리며 새로고침 뒤에도 유지한다", async ({ page }) => {
    const requested = recordBarRequests(page);
    await openChart(page, "/chart?symbol=005930");
    const nav = page.getByRole("navigation", { name: "봉 주기" });
    const minuteChip = nav.locator('[data-period-chip="minute"]');

    await minuteChip.click();
    await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 통합 5분");
    await minuteChip.click();
    const menu = page.getByRole("menu", { name: "다른 주기", exact: true });
    await expect(menu.getByRole("menuitemradio")).toHaveText(["1분", "3분", "5분", "10분", "15분", "30분", "60분", "120분", "240분", "분기", "년"]);
    expect(await menu.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);

    await menu.getByRole("menuitemradio", { name: "120분", exact: true }).click();
    await expectAlignedLongMinuteBars(page, requested, "삼성전자 통합 120분", { symbol: "005930", venue: "combined", period: "120m" }, 7_200);
    await expect(minuteChip).toHaveText("120분");

    await minuteChip.click();
    await page.getByRole("menu", { name: "다른 주기", exact: true }).getByRole("menuitemradio", { name: "240분", exact: true }).click();
    await expectAlignedLongMinuteBars(page, requested, "삼성전자 통합 240분", { symbol: "005930", venue: "combined", period: "240m" }, 14_400);
    await expect(minuteChip).toHaveText("240분");

    requested.length = 0;
    await reloadChart(page);
    await expectAlignedLongMinuteBars(page, requested, "삼성전자 통합 240분", { symbol: "005930", venue: "combined", period: "240m" }, 14_400);
    await expect(minuteChip).toHaveText("240분");
    await expect(minuteChip).toHaveAttribute("aria-pressed", "true");
  });
});
