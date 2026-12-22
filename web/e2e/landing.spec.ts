import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./harness";

const SCREENS = path.resolve("../target/ux-screens");
const HEADINGS = [
  /하루 수백만 틱/,
  /틱이 모이면/,
  /지나간 1초를/,
  /한 종목에서/,
  /닮은 순간을/,
  /믿기 전에,/,
  /매매가 끝나면/,
  /이제, 당신의 틱을/,
] as const;
const CAPTION_FIGURES = [
  "FIG.01",
  "FIG.02",
  "FIG.03",
  "FIG.04",
  "FIG.05",
  "FIG.06",
  "FIG.07",
  "FIG.08",
] as const;
const FOOTER_COPY = "증권사 키와 주문은 사용자 PC에서 증권사로 바로 갑니다.";

const landing = (page: Page) => page.getByTestId("landing");
const story = (page: Page) => page.getByRole("region", { name: "스크롤 이야기" });
const pageShortcuts = (page: Page) => page.getByRole("region", { name: "페이지 바로가기" });
const caption = (page: Page) => story(page).locator(".landing-caption");
const annotations = (page: Page) => story(page).locator(".landing-annotations");
const loginButton = (page: Page) => page.getByRole("button", { name: "로그인", exact: true });
const loginDialog = (page: Page) => page.getByRole("dialog", { name: "로그인", exact: true });

async function shot(page: Page, name: string, settleFrames = 0) {
  if (process.env.VALLY_E2E_SCREENSHOTS !== "1") return;
  if (settleFrames > 0) {
    await page.evaluate(
      (frames) => new Promise<void>((resolve) => {
        let remaining = frames;
        const tick = () => {
          remaining -= 1;
          if (remaining <= 0) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
      settleFrames,
    );
  }
  await mkdir(SCREENS, { recursive: true });
  await page.screenshot({ path: path.join(SCREENS, name) });
}

const scrollToScene = (page: Page, sceneIndex: number, localOffset = 0.2) =>
  landing(page).evaluate(
    (el, { index, offset, count }) => {
      const pin = el.querySelector<HTMLElement>(".landing-pin");
      if (!pin) return;
      const range = Math.max(0, pin.offsetHeight - el.clientHeight);
      const progress = index <= 0 && offset <= 0 ? 0 : Math.min(1, (index + offset) / count);
      el.scrollTop = pin.offsetTop + progress * range;
    },
    { index: sceneIndex, offset: localOffset, count: HEADINGS.length },
  );

const scrollToEnd = (page: Page) => landing(page).evaluate((el) => { el.scrollTop = el.scrollHeight; });

async function expectInsideWidth(locator: Locator, width: number) {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(width);
}

const horizontalOverflow = (page: Page) => page.evaluate(() => ({
  document: document.documentElement.scrollWidth,
  landing: document.querySelector<HTMLElement>("[data-testid=landing]")!.scrollWidth,
}));

test.describe("1440×900", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("로컬 모드 데스크톱 /home에서는 히어로·시장 요약·돈 흐름·국내 주식·업종 지도·커뮤니티가 보이고 옛 바로가기는 없다", async ({ page }) => {
    await page.goto("/home");
    await expect(page.getByTestId("logged-in-home")).toBeVisible();
    await expect(landing(page)).toHaveCount(0);
    await expect(loginButton(page)).toHaveCount(0);
    await expect(pageShortcuts(page)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "작업 영역 열기", exact: true })).toHaveCount(0);
    for (const section of ["hero", "indices", "flow", "ranking"]) {
      await expect(page.locator(`[data-home-section='${section}']`)).toBeVisible();
    }
    await expect(page.locator("[data-home-section='sectors']")).toBeVisible();
    await expect(page.locator("[data-home-section='community']")).toBeVisible();
    await expect(page.getByTestId("popular-community-card")).toBeVisible();
    await shot(page, "landing-home-desktop.png");

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(overflow).toBeLessThanOrEqual(1440);
  });

  test("데스크톱 로그아웃은 /home을 보이고 로그인 단추가 창을 열며 Esc·바깥 클릭으로 닫힌다", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await page.goto("/");
    await expect(page).toHaveURL(/\/home$/);
    await expect(page.getByTestId("logged-in-home")).toBeVisible();
    await expect(landing(page)).toHaveCount(0);
    await expect(loginButton(page)).toHaveAttribute("aria-expanded", "false");
    await loginButton(page).click();
    await expect(loginDialog(page)).toBeVisible();
    await expect(loginDialog(page).getByRole("heading", { name: "로그인", exact: true })).toBeVisible();
    await expect(loginButton(page)).toHaveAttribute("aria-expanded", "true");
    await shot(page, "landing-login-desktop.png");

    await page.keyboard.press("Escape");
    await expect(loginDialog(page)).toHaveCount(0);
    await expect(loginButton(page)).toHaveAttribute("aria-expanded", "false");
    await expect(loginButton(page)).toBeFocused();

    await loginButton(page).click();
    await expect(loginDialog(page)).toBeVisible();
    await page.mouse.click(300, 600);
    await expect(loginDialog(page)).toHaveCount(0);
    await expect(loginButton(page)).toHaveAttribute("aria-expanded", "false");
  });
});

test.describe("390×844", () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test("가로 스크롤이 없고 여덟 장 제목·주석 숨김·로그인 창 단추가 화면 폭 안에 들어온다", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await page.goto("/");
    await expect(landing(page)).toBeVisible();
    await expect(page.locator(".landing-rail")).not.toBeVisible();
    await expect(annotations(page)).not.toBeVisible();
    await shot(page, "landing-phone.png", 100);

    for (let sceneIndex = 0; sceneIndex < HEADINGS.length; sceneIndex++) {
      const step = sceneIndex + 1;
      await scrollToScene(page, sceneIndex, sceneIndex === 0 ? 0 : 0.2);
      await expect(story(page)).toHaveAttribute("data-step", String(step));
      const heading = page.getByRole("heading", { name: HEADINGS[sceneIndex]! });
      await expect(heading).toBeVisible();
      await expectInsideWidth(heading, 390);
      expect(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
      await expect(caption(page)).toBeVisible();
      await expect(caption(page)).toContainText(CAPTION_FIGURES[sceneIndex]!);
      await expectInsideWidth(caption(page), 390);
      const overflow = await horizontalOverflow(page);
      expect(overflow.document).toBeLessThanOrEqual(390);
      expect(overflow.landing).toBeLessThanOrEqual(390);
    }

    await scrollToScene(page, 0, 0);
    await expectInsideWidth(loginButton(page), 390);
    await loginButton(page).click();
    await expect(loginDialog(page)).toBeVisible();
    for (const name of ["Google로 로그인", "네이버 로그인"]) await expectInsideWidth(loginDialog(page).getByRole("button", { name }), 390);
    await expectInsideWidth(loginDialog(page), 390);
    await shot(page, "landing-login-phone.png");

    await page.keyboard.press("Escape");
    await scrollToEnd(page);
    await expect(page.getByText(FOOTER_COPY, { exact: true })).toBeInViewport();
    expect((await horizontalOverflow(page)).landing).toBeLessThanOrEqual(390);
  });

  test("움직임 줄이기도 가로 스크롤이 없다", async ({ page, scenario }) => {
    scenario.publicMode.enable(null);
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    await expect(story(page)).toHaveCSS("position", "static");
    for (const name of HEADINGS) {
      const heading = page.getByRole("heading", { name });
      await expect(heading).toBeVisible();
      await expectInsideWidth(heading, 390);
    }
    const overflow = await horizontalOverflow(page);
    expect(overflow.document).toBeLessThanOrEqual(390);
    expect(overflow.landing).toBeLessThanOrEqual(390);
    await shot(page, "landing-reduced-motion-phone.png");
  });
});

test("local_only: 랜딩이 없다", async ({ page }) => {
  await page.goto("/?symbol=005930");
  await expect(page.getByRole("region", { name: /^칸 1: / })).toHaveAttribute("aria-busy", "false");
  await expect(landing(page)).toHaveCount(0);
});
