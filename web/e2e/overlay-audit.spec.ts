import type { Locator, Page } from "@playwright/test";
import { activateWindowById, cell, chartPeriods, desktopVenueCombo, expect, test, type Scenario } from "./harness";
import { accountMenuButton, openSystemSettings } from "./system-menu";
import { CLOCK, chartReady, openTradingWorkspace, seedWatchlist, serveMarketData, useLook } from "./ui-audit-data";

test.use({ viewport: { width: 1440, height: 900 }, clockStart: CLOCK });

interface OverlaySample {
  readonly name: string;
  readonly kind: "menu" | "popover" | "dialog";
  readonly bg: string;
  readonly bgToken: string;
  readonly hasFrame: boolean;
  readonly leftStarts: readonly number[];
  readonly iconLefts: readonly number[];
  readonly textLeftsWithIcon: readonly number[];
  readonly fontSizes: readonly number[];
  readonly fontWeights: readonly number[];
  readonly semiboldPercent: number;
  readonly semiboldHeadings: readonly string[];
  readonly has700: boolean;
  readonly rowHeights: readonly number[];
  readonly borderSides: number;
  readonly checkboxes: number;
  readonly switches: number;
  readonly menuHeadingNonText3: readonly string[];
  readonly kbdWithBorder: number;
}

async function openDefault(page: Page, scenario: Scenario, theme = "editorial-dark"): Promise<void> {
  await useLook(page, theme);
  seedWatchlist(scenario);
  serveMarketData(scenario);
  await page.goto("/?symbol=005930");
  await chartReady(page);
  await expect(page.locator("li[data-code='000660']").first()).toContainText("SK하이닉스");
}

async function measureOverlay(page: Page, target: Locator, name: string, kind: "menu" | "popover" | "dialog"): Promise<OverlaySample> {
  await expect(target).toBeVisible();
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const result = await target.evaluate((root, meta) => {
    const surface = root.closest<HTMLElement>(".ui-dialog, .ui-popover") ?? (root as HTMLElement);
    const probe = document.createElement("span");
    document.body.append(probe);
    const resolvedBg = (token: string): string => {
      probe.style.backgroundColor = `var(${token})`;
      return getComputedStyle(probe).backgroundColor;
    };
    const resolvedColor = (token: string): string => {
      probe.style.color = `var(${token})`;
      return getComputedStyle(probe).color;
    };
    const tokenOverlay = resolvedBg("--overlay");
    const tokenRaised = resolvedBg("--raised");
    const tokenSurface = resolvedBg("--surface");
    const tokenText3 = resolvedColor("--text-3");
    const gridLine = resolvedColor("--line-subtle");
    probe.remove();

    const surfaceStyle = getComputedStyle(surface);
    const bg = surfaceStyle.backgroundColor;
    const bgToken = bg === tokenOverlay ? "--overlay" : bg === tokenRaised ? "--raised" : bg === tokenSurface ? "--surface" : bg;
    const surfaceRect = surface.getBoundingClientRect();
    const hasFrame = surface.querySelector(":scope > .pop-frame") !== null || surface.classList.contains("pop-frame");
    const invisibleColor = (color: string): boolean => color === "transparent" || color === gridLine || /(?:,\s*|\/\s*)0\)$/.test(color);
    const sides = ["top", "right", "bottom", "left"] as const;

    const leftStarts = new Set<number>();
    const iconLefts = new Set<number>();
    const textLeftsWithIcon = new Set<number>();
    const fontSizes = new Set<number>();
    const fontWeights = new Set<number>();
    const rowHeights = new Set<number>();
    const semiboldHeadings: string[] = [];
    const menuHeadingNonText3: string[] = [];
    let borderSides = 0;
    let texts = 0;
    let semibold = 0;
    let has700 = false;
    let checkboxes = 0;
    let switches = 0;
    let kbdWithBorder = 0;

    const all = [surface, ...surface.querySelectorAll<HTMLElement>("*")];
    for (const el of all) {
      if (el.closest(".sr-only") !== null || el.classList.contains("sr-only")) continue;
      const box = el.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      const st = getComputedStyle(el);
      if (st.visibility === "hidden" || st.display === "none") continue;

      if (el !== surface) {
        for (const side of sides) {
          const w = st.getPropertyValue(`border-${side}-width`);
          const k = st.getPropertyValue(`border-${side}-style`);
          const c = st.getPropertyValue(`border-${side}-color`);
          if (w === "0px" || k === "none" || invisibleColor(c)) continue;
          borderSides += 1;
        }
      }

      if (el.tagName === "KBD") {
        const hasB = sides.some((side) => {
          const w = st.getPropertyValue(`border-${side}-width`);
          const k = st.getPropertyValue(`border-${side}-style`);
          const c = st.getPropertyValue(`border-${side}-color`);
          return w !== "0px" && k !== "none" && !invisibleColor(c);
        });
        if (hasB) kbdWithBorder += 1;
      }

      if (el.matches('input[type="checkbox"], [role="checkbox"]')) checkboxes += 1;
      if (el.matches('[role="switch"]')) switches += 1;

      if (el.matches(".ui-menu-heading, .pop-group-label")) {
        if (st.color !== tokenText3) menuHeadingNonText3.push(`${(el.textContent ?? "").trim()}:${st.color}`);
      }

      if (el.matches('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="tab"], .pop-item, .ow-main, .acct-item, .ws-row')) {
        if (meta.kind === "dialog" || !el.matches(".ws-act, .acct-theme-item, .acct-key-action, .acct-credit, .layout-mode-segments .ui-seg-item")) {
          rowHeights.add(Math.round(box.height));
        }
        const icon = el.querySelector<HTMLElement>("[data-menu-icon], .ow-icon, svg");
        if (icon && icon.closest(".ow-quick") === null) {
          const ib = icon.getBoundingClientRect();
          if (ib.width > 0) iconLefts.add(Math.round(ib.left - surfaceRect.left));
          const label = el.querySelector<HTMLElement>("[data-menu-label], .pop-item-label, .ow-name, .ws-row-name, .ws-new-label");
          if (label) {
            const lb = label.getBoundingClientRect();
            if (lb.width > 0) textLeftsWithIcon.add(Math.round(lb.left - surfaceRect.left));
          }
        }
      }

      const ownText = Array.from(el.childNodes).find((n) => n.nodeType === Node.TEXT_NODE && (n.textContent ?? "").trim() !== "");
      if (!ownText) continue;
      texts += 1;
      const fs = Math.round(parseFloat(st.fontSize));
      const fw = Math.round(Number(st.fontWeight));
      fontSizes.add(fs);
      fontWeights.add(fw);
      if (fw >= 700) has700 = true;
      if (fw >= 600) {
        semibold += 1;
        if (el.matches("h1, h2, h3, h4, .pop-frame-title, .sys-title, .sys-nav-title")) {
          semiboldHeadings.push(`${el.tagName.toLowerCase()}.${Array.from(el.classList).slice(0, 2).join(".")}:${(ownText.textContent ?? "").trim().slice(0, 24)}`);
        }
      }
      const range = document.createRange();
      range.selectNodeContents(ownText);
      const r = range.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) {
        const dx = Math.round(r.left - surfaceRect.left);
        if (dx >= 0 && dx <= 60) leftStarts.add(dx);
      }
    }

    return {
      name: meta.name,
      kind: meta.kind,
      bg,
      bgToken,
      hasFrame,
      leftStarts: Array.from(leftStarts).sort((a, b) => a - b),
      iconLefts: Array.from(iconLefts).sort((a, b) => a - b),
      textLeftsWithIcon: Array.from(textLeftsWithIcon).sort((a, b) => a - b),
      fontSizes: Array.from(fontSizes).sort((a, b) => a - b),
      fontWeights: Array.from(fontWeights).sort((a, b) => a - b),
      semiboldPercent: texts === 0 ? 0 : Math.ceil((semibold / texts) * 100),
      semiboldHeadings,
      has700,
      rowHeights: Array.from(rowHeights).sort((a, b) => a - b),
      borderSides,
      checkboxes,
      switches,
      menuHeadingNonText3,
      kbdWithBorder,
    };
  }, { name, kind });
  console.log(`overlay-measure: ${JSON.stringify(result)}`);
  expect.soft(result.bgToken, `${name} background`).toBe("--overlay");
  if (kind !== "dialog") {
    expect.soft(result.hasFrame, `${name} PopoverFrame`).toBe(true);
    if (result.rowHeights.length > 0) {
      expect.soft(result.rowHeights, `${name} selectable row height 28px`).toEqual([28]);
    }
    if (result.textLeftsWithIcon.length > 0) {
      expect.soft(result.textLeftsWithIcon[0], `${name} icon row text start 36px`).toBe(36);
    }
  }
  expect.soft(result.has700, `${name} no 700 weight`).toBe(false);
  expect.soft(result.fontSizes.filter((s) => s === 14 || s === 20), `${name} no 14/20px`).toEqual([]);
  expect.soft(result.menuHeadingNonText3, `${name} menu heading --text-3`).toEqual([]);
  expect.soft(result.kbdWithBorder, `${name} borderless Kbd`).toBe(0);
  if (kind === "dialog") {
    expect.soft(result.semiboldPercent, `${name} semibold <= 20%`).toBeLessThanOrEqual(20);
    expect.soft(result.semiboldHeadings.length, `${name} single 600 heading`).toBeLessThanOrEqual(1);
  }
  return result;
}

test("overlay-measure d01 상단 메뉴·우클릭 @measure", async ({ page, scenario }) => {
  await openDefault(page, scenario);
  await page.getByRole("button", { name: "창 더하기", exact: true }).click();
  await measureOverlay(page, page.getByRole("menu").first(), "addmenu", "menu");
  await page.keyboard.press("Escape");

  await accountMenuButton(page).click();
  await measureOverlay(page, page.getByRole("menu", { name: "계정 메뉴" }), "account-menu", "menu");
  await page.keyboard.press("Escape");

  const box = (await cell(page).boundingBox())!;
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.45, { button: "right" });
  await measureOverlay(page, page.getByRole("menu").first(), "chart-context", "menu");
  await page.keyboard.press("Escape");

  await page.locator("li[data-code='000660']").first().click({ button: "right" });
  await measureOverlay(page, page.getByRole("menu").first(), "watch-context", "menu");
});

test("overlay-measure d01 대화상자·지표 @measure", async ({ page, scenario }) => {
  await openDefault(page, scenario);
  await page.keyboard.press("/");
  const search = page.getByRole("dialog", { name: "종목 검색" });
  await page.keyboard.type("삼성");
  await expect(search.getByRole("option").first()).toContainText("삼성");
  await measureOverlay(page, search, "search-typed", "dialog");
  await page.keyboard.press("Escape");

  await page.keyboard.press("Shift+?");
  await measureOverlay(page, page.getByRole("dialog").first(), "hotkeys", "dialog");
  await page.keyboard.press("Escape");

  await page.keyboard.press("i");
  await measureOverlay(page, page.getByRole("dialog").first(), "indicator-add", "popover");
});

test("overlay-measure d06 시스템 설정 @measure", async ({ page, scenario }) => {
  await openDefault(page, scenario);
  await openSystemSettings(page);
  const dialog = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await measureOverlay(page, dialog, "settings-default", "dialog");
  const styles = await dialog.evaluate((el) => {
    const navTitle = el.querySelector<HTMLElement>(".sys-nav-title")!;
    const title = el.querySelector<HTMLElement>(".sys-title")!;
    const tabs = Array.from(el.querySelectorAll<HTMLElement>(".sys-nav-tab")).map((t) => Math.round(t.getBoundingClientRect().height));
    const probe = document.createElement("span");
    probe.style.color = "var(--text-2)";
    document.body.append(probe);
    const text2 = getComputedStyle(probe).color;
    probe.remove();
    const ns = getComputedStyle(navTitle);
    const ts = getComputedStyle(title);
    return {
      navTitle: { fs: ns.fontSize, fw: ns.fontWeight, isText2: ns.color === text2, color: ns.color },
      title: { fs: ts.fontSize, fw: ts.fontWeight, text: title.textContent?.trim() },
      tabHeights: tabs,
    };
  });
  console.log(`overlay-settings-styles: ${JSON.stringify(styles)}`);
  expect(styles.navTitle).toMatchObject({ fs: "13px", fw: "500", isText2: true });
  expect(styles.title).toMatchObject({ fs: "17px", fw: "600" });
  expect(styles.tabHeights.every((h) => h === 32)).toBe(true);
  const tabs = dialog.getByRole("tab", { disabled: false });
  const count = await tabs.count();
  for (let i = 1; i < Math.min(count, 4); i += 1) {
    const label = (await tabs.nth(i).textContent())?.trim() ?? String(i);
    await tabs.nth(i).click();
    await measureOverlay(page, dialog, `settings-${label}`, "dialog");
  }
});

test("overlay-measure e01 차트 팝오버 1 @measure", async ({ page, scenario }) => {
  await openDefault(page, scenario);
  await cell(page).getByRole("combobox", { name: "가격축 방식" }).click();
  await measureOverlay(page, page.getByRole("menu", { name: "가격축 방식" }), "axis-mode", "menu");
  await page.keyboard.press("Escape");

  await page.locator('[data-testid="chart-drawing-toggle"]').first().click();
  await page.getByRole("button", { name: "선 도구 펼치기", exact: true }).click();
  await measureOverlay(page, page.getByRole("menu").first(), "draw-flyout", "menu");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "드로잉 단축키 도움말", exact: true }).click();
  const drawHelp = await measureOverlay(page, page.getByRole("dialog", { name: "드로잉 단축키" }), "draw-help", "popover");
  expect(drawHelp.borderSides).toBeLessThanOrEqual(6);
  await page.keyboard.press("Escape");

  await desktopVenueCombo(page).click();
  await measureOverlay(page, page.getByRole("menu", { name: "거래소", exact: true }), "venue", "menu");
});

test("overlay-measure e01 작업영역 팝오버 2 @measure", async ({ page, scenario }) => {
  await openDefault(page, scenario);
  await page.getByRole("button", { name: /^레이아웃: / }).click();
  await measureOverlay(page, page.getByRole("menu", { name: "레이아웃", exact: true }), "layout-menu", "menu");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: /^열린 창 \d+/ }).click();
  await measureOverlay(page, page.getByRole("dialog", { name: "열린 창", exact: true }), "open-windows", "popover");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: "관심종목 열 설정" }).first().click();
  const watchCols = await measureOverlay(page, page.getByRole("dialog", { name: "관심종목 열 설정" }), "watch-columns", "popover");
  expect(watchCols.checkboxes).toBe(0);
  expect(watchCols.switches).toBeGreaterThan(0);
  await page.keyboard.press("Escape");

  await page.locator("[data-jump-cal-trigger]").first().click();
  await measureOverlay(page, page.getByRole("dialog", { name: "과거 날짜 선택", exact: true }), "jump-calendar", "popover");
});

test("overlay-measure e01 분봉·연동색·10호가 @measure", async ({ page, scenario }) => {
  await openTradingWorkspace(page, scenario);
  const minutes = chartPeriods(page).getByRole("button", { name: "분봉", exact: true });
  if ((await minutes.getAttribute("aria-pressed")) !== "true") await minutes.click();
  await expect(minutes).toHaveAttribute("aria-pressed", "true");
  await chartReady(page);
  await minutes.click();
  await measureOverlay(page, page.getByRole("menu").first(), "minute", "menu");
  await page.keyboard.press("Escape");

  await page.getByRole("button", { name: /^연동 색: / }).nth(1).click();
  await measureOverlay(page, page.getByRole("menu", { name: "연동 색" }), "link-swatch", "menu");
  await page.keyboard.press("Escape");

  await activateWindowById(page, "book");
  await page.getByTestId("book-settings-button").click();
  await measureOverlay(page, page.getByTestId("book-settings"), "book-settings", "popover");
});

for (const theme of ["editorial-dark", "editorial-light"] as const) {
  test(`overlay-shots ${theme} @measure`, async ({ page, scenario }) => {
    await openDefault(page, scenario, theme);
    await openSystemSettings(page);
    const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
    await expect(settings).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`${theme}-settings.png`), animations: "disabled", caret: "hide" });
    await page.keyboard.press("Escape");

    await page.keyboard.press("Shift+?");
    await expect(page.getByRole("dialog").first()).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`${theme}-hotkeys.png`), animations: "disabled", caret: "hide" });
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: /^레이아웃: / }).click();
    await expect(page.getByRole("menu", { name: "레이아웃", exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`${theme}-layout.png`), animations: "disabled", caret: "hide" });
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: /^열린 창 \d+/ }).click();
    await expect(page.getByRole("dialog", { name: "열린 창", exact: true })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`${theme}-open-windows.png`), animations: "disabled", caret: "hide" });
    await page.keyboard.press("Escape");

    await page.getByRole("button", { name: "관심종목 열 설정" }).first().click();
    await expect(page.getByRole("dialog", { name: "관심종목 열 설정" })).toBeVisible();
    await page.screenshot({ path: test.info().outputPath(`${theme}-watch-columns.png`), animations: "disabled", caret: "hide" });
  });
}
