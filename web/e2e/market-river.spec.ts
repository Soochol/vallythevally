import type { Page } from "@playwright/test";
import type { MarketOverviewSectorsCard } from "../src/api/generated/MarketOverviewSectorsCard";
import { marketOverviewBaseline } from "./fixtures/market-data";
import { section } from "./fixtures/market-page";
import { expect, test } from "./harness";

const river = (page: Page) => section(page, "river");
const plot = (page: Page) => river(page).locator(".rv-plot");
const readout = (page: Page) => river(page).getByTestId("river-readout");
const block = (page: Page, name: RegExp) => plot(page).getByRole("button", { name });
const bank = (page: Page, investor: string, side: "sell" | "buy") => plot(page).locator(`.rv-bank[data-investor="${investor}"][data-side="${side}"]`);
const dropPixels = (page: Page) => plot(page).locator("canvas").nth(1).evaluate((canvas) => (canvas as HTMLCanvasElement).toDataURL());
const nextFrames = (page: Page) => page.evaluate(() => new Promise<void>((resolve) => {
  let left = 5;
  const step = () => (left-- > 0 ? requestAnimationFrame(step) : resolve());
  requestAnimationFrame(step);
}));

test.use({ viewport: { width: 1440, height: 900 } });

test("첫 구획은 두 지수와 자료 기준을 한 줄로 보이고 강의 양쪽에 투자자, 가운데에 업종을 놓는다", async ({ page }) => {
  await page.goto("/");
  const markets = river(page).getByRole("region", { name: "시장 고르기" });
  const kospi = markets.getByRole("button", { name: /^코스피/ });
  await expect(kospi).toContainText("2,650.12");
  await expect(kospi).toContainText("+0.85% (+22.34)");
  await expect(kospi.locator(".rv-market-level")).toHaveAttribute("data-tone", "up");
  await expect(river(page).getByRole("status", { name: "자료 신선도" })).toHaveCount(1);
  const axis = async (target: ReturnType<typeof river>) => { const box = (await target.boundingBox())!; return box.x + box.width / 2; };
  expect(Math.abs((await axis(markets)) - (await axis(block(page, /^전기전자/))))).toBeLessThanOrEqual(1);
  await expect(bank(page, "institution", "sell")).toContainText("1,015억");
  await expect(bank(page, "foreign", "buy")).toContainText("1,751억");
  await expect(block(page, /^전기전자/)).toContainText("+2.10%");
  const [sell, middle, buy] = [(await bank(page, "institution", "sell").boundingBox())!, (await block(page, /^전기전자/).boundingBox())!, (await bank(page, "foreign", "buy").boundingBox())!];
  await expect(bank(page, "institution", "sell")).toContainText("기관 매도");
  await expect(bank(page, "foreign", "buy")).toContainText("외국인 매수");
  expect(sell.x + sell.width).toBeLessThan(middle.x);
  expect(middle.x + middle.width).toBeLessThan(buy.x);
});

test("업종에 손을 올리면 그 업종의 투자자별 순매수를 읽어 주고, 누르면 손을 떼도 남으며 다시 누르면 비운다", async ({ page }) => {
  await page.goto("/");
  const electronics = block(page, /^전기전자/);
  await expect(readout(page)).toBeEmpty();
  await electronics.hover();
  await expect(readout(page)).toContainText("전기전자 +2.10%");
  await expect(readout(page)).toContainText("외국인 +1,500억");
  await expect(readout(page)).toContainText("기관 −800억");
  await expect(block(page, /^금융업/)).toHaveAttribute("data-dimmed", "true");

  await electronics.click();
  await page.mouse.move(0, 0);
  await expect(readout(page)).toContainText("전기전자 +2.10%");
  await electronics.click();
  await page.mouse.move(0, 0);
  await expect(readout(page)).toBeEmpty();
});

test("투자자에 초점을 두면 많이 사거나 판 업종을 읽어 준다", async ({ page }) => {
  await page.goto("/");
  await bank(page, "institution", "sell").focus();
  await expect(readout(page)).toContainText("기관이 많이 판 업종");
  await expect(readout(page)).toContainText("전기전자 800억");
});

test("코스닥을 고르면 강이 코스닥으로 바뀐다", async ({ page, scenario }) => {
  await page.goto("/");
  const markets = river(page).getByRole("region", { name: "시장 고르기" });
  await expect(markets.getByRole("button", { name: /^코스피/ })).toHaveAttribute("aria-pressed", "true");
  const level = (name: RegExp) => markets.getByRole("button", { name }).locator(".rv-market-level");
  const drawnHeight = async (name: RegExp) => (await level(name).boundingBox())!.height;
  await expect(level(/^코스피/)).toHaveAttribute("data-tone", "up");
  await expect(level(/^코스닥/)).not.toHaveAttribute("data-tone");
  expect(await drawnHeight(/^코스피/)).toBeGreaterThan(await drawnHeight(/^코스닥/));
  await expect(markets.locator(".rv-light")).toHaveAttribute("data-market", "kospi");
  await markets.getByRole("button", { name: /^코스닥/ }).click();
  await expect(plot(page)).toHaveAccessibleName("코스닥 투자자와 업종 사이의 순매수 흐름");
  await expect(level(/^코스피/)).not.toHaveAttribute("data-tone");
  await expect(markets.locator(".rv-light")).toHaveAttribute("data-market", "kosdaq");
  await expect.poll(async () => (await drawnHeight(/^코스닥/)) > (await drawnHeight(/^코스피/))).toBe(true);
  await expect(block(page, /^반도체/)).toBeVisible();
  await expect.poll(() => scenario.requests.some((request) => request.url().includes("/api/market-overview/sectors?market=kosdaq"))).toBe(true);
});

test("표로 보기를 누르면 두 시장의 업종 순위 표가 열리고 업종을 누르면 순환 지도에서 그 업종이 강조된다", async ({ page }) => {
  await page.goto("/");
  const toggle = river(page).getByRole("button", { name: "표로 보기" });
  await toggle.click();
  const kospi = river(page).getByRole("table", { name: "코스피 업종 순위" });
  await expect(river(page).getByRole("table", { name: "코스닥 업종 순위" })).toBeVisible();
  expect(await kospi.locator("thead th").allTextContents()).toEqual(expect.arrayContaining(["등락률", "거래대금", "외국인", "기관", "개인"]));
  await expect(kospi.locator("tbody tr")).toHaveCount(11);
  await kospi.getByRole("button", { name: /더 보기/ }).click();
  await expect(kospi.locator("tbody tr")).toHaveCount(14);

  await kospi.getByRole("button", { name: "금융업", exact: true }).click();
  await expect(page).toHaveURL(/rrg=sectors/);
  await expect(section(page, "sectors").getByRole("button", { name: /^금융업 (주도|강해지는 중|힘 빠지는 중|소외)/ })).toHaveAttribute("aria-pressed", "true");

  await river(page).getByRole("button", { name: "표 접기" }).click();
  await expect(kospi).toHaveCount(0);
});

test("업종별 수급을 받지 못하면 강 자리에만 오류와 다시 시도를 보이고 지수와 다음 구획은 그대로다", async ({ page, scenario }) => {
  let failing = true;
  scenario.on(
    (url) => failing && url.pathname === "/api/market-overview/sectors",
    () => ({ status: 503, body: { error: { code: "kiwoom_unavailable", message: "지연", reason: null, retryAt: null, manualActionRequired: false } } }),
  );
  await page.goto("/");
  await expect(river(page).getByRole("alert")).toContainText("잠시 뒤 다시 시도하세요");
  await expect(river(page).getByRole("region", { name: "시장 고르기" })).toContainText("2,650.12");
  await expect(section(page, "top").getByTestId("card-breadth").first()).toBeVisible();
  failing = false;
  await river(page).getByRole("button", { name: "다시 시도" }).click();
  await expect(block(page, /^전기전자/)).toBeVisible();
});

test("업종별 수급이 모두 0이면 빈 그림 대신 아직 집계가 없다고 알린다", async ({ page, scenario }) => {
  const card = marketOverviewBaseline(new URL("http://host/api/market-overview/sectors?market=kospi"), "GET")!.body as MarketOverviewSectorsCard;
  if (card.flows.status !== "ok") throw new Error("expected ok flows fixture");
  const flows = card.flows.value.map((flow) => ({ ...flow, foreignEok: 0, institutionEok: 0, individualEok: 0 }));
  scenario.reply((url) => url.pathname === "/api/market-overview/sectors", { body: { ...card, flows: { status: "ok", value: flows } } });
  await page.goto("/");
  await expect(river(page)).toContainText("아직 집계된 업종별 수급이 없습니다");
  await expect(plot(page)).toHaveCount(0);
});

test("강의 점은 평소에 흐르고 동작 줄이기를 켠 기기에서는 멈춰 있다", async ({ page }) => {
  await page.goto("/");
  await expect(block(page, /^전기전자/)).toBeVisible();
  const moving = await dropPixels(page);
  await expect.poll(async () => (await dropPixels(page)) !== moving).toBe(true);

  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.reload();
  await expect(block(page, /^전기전자/)).toBeVisible();
  await nextFrames(page);
  const still = await dropPixels(page);
  await nextFrames(page);
  expect(await dropPixels(page)).toBe(still);
});
