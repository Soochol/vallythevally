import { expect, test } from "./harness";

test.use({ viewport: { width: 1440, height: 900 } });

test("상단 바 호가 복기 버튼이 heartbeat 없이 탐색 툴바로 모핑하고 Space·Esc·종료·포커스·reducedMotion을 지킨다", async ({ page, scenario }) => {
  scenario.reply("/api/book-replay/access", { body: { available: true } });
  await page.goto("/");

  const bar = page.getByRole("toolbar", { name: "차트 도구 막대" });
  const slot = bar.locator(".topbar-search-slot");
  const replay = slot.getByRole("button", { name: "호가 복기", exact: true });
  const exploreToolbar = slot.getByRole("toolbar", { name: "호가 복기 툴바" });
  const search = slot.locator(".shell-search");
  const clock = slot.getByTestId("topbar-clock");

  await expect(replay).toBeVisible();
  await expect(replay).toHaveText("호가 복기");
  await expect(replay).toHaveAttribute("title", "호가 복기");
  await expect(replay).toHaveAttribute("aria-pressed", "false");
  await expect(exploreToolbar).toHaveCount(0);

  const replayBox = (await replay.boundingBox())!;
  const searchBox = (await search.boundingBox())!;
  expect(replayBox.x + replayBox.width).toBeLessThanOrEqual(searchBox.x);
  expect(searchBox.x - (replayBox.x + replayBox.width)).toBeLessThanOrEqual(16);
  const replayCenterY = replayBox.y + replayBox.height / 2;
  const searchCenterY = searchBox.y + searchBox.height / 2;
  expect(Math.abs(replayCenterY - searchCenterY)).toBeLessThanOrEqual(2);

  const idleStyle = await replay.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      animationName: cs.animationName,
      borderTopWidth: cs.borderTopWidth,
      borderBottomWidth: cs.borderBottomWidth,
      borderTopColor: cs.borderTopColor,
    };
  });
  expect(idleStyle.animationName).toBe("none");
  expect(idleStyle.borderTopWidth).toBe("1px");
  expect(idleStyle.borderBottomWidth).toBe("1px");
  expect(idleStyle.borderTopColor).not.toBe("rgba(0, 0, 0, 0)");

  await replay.click();
  await expect(exploreToolbar).toBeVisible();
  await expect(exploreToolbar).toBeFocused();
  await expect(clock).toBeVisible();
  await expect.poll(() => search.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(1);

  await page.keyboard.press("Space");
  await expect(exploreToolbar).toBeVisible();
  await expect(replay).toHaveCount(0);

  await page.keyboard.press("Escape");
  await expect(exploreToolbar).toHaveCount(0);
  await expect(replay).toBeVisible();
  await expect(replay).toBeFocused();
  await expect.poll(() => search.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(20);

  await replay.click();
  await expect(exploreToolbar).toBeVisible();
  await expect(exploreToolbar).toBeFocused();
  await exploreToolbar.getByTestId("explore-replay-exit").click();
  await expect(exploreToolbar).toHaveCount(0);
  await expect(replay).toBeVisible();
  await expect(replay).toBeFocused();

  await page.emulateMedia({ reducedMotion: "reduce" });
  const readDurations = () =>
    slot.evaluate((el) => {
      const pick = (sel: string) => {
        const node = el.querySelector(sel);
        return node ? getComputedStyle(node).transitionDuration : null;
      };
      return {
        morph: pick(".replay-morph"),
        idle: pick(".replay-morph-idle"),
        bar: pick(".replay-morph-bar"),
        search: pick(".shell-search"),
      };
    });
  expect(await readDurations()).toEqual({ morph: "0s", idle: "0s", bar: "0s", search: "0s" });

  await replay.click();
  await expect(exploreToolbar).toBeVisible();
  expect(await readDurations()).toEqual({ morph: "0s", idle: "0s", bar: "0s", search: "0s" });
});

test("1280·1024·832·768 폭의 idle과 explore 상태에서 상단 바와 복기 툴바가 넘치지 않고 폭별 항목을 접는다", async ({ page, scenario }) => {
  scenario.reply("/api/book-replay/access", { body: { available: true } });
  await page.goto("/");

  const bar = page.getByRole("toolbar", { name: "차트 도구 막대" });
  const replay = bar.getByRole("button", { name: "호가 복기", exact: true });
  const exploreToolbar = bar.getByRole("toolbar", { name: "호가 복기 툴바" });
  const search = bar.locator(".shell-search");
  const clock = bar.getByTestId("topbar-clock");

  for (const width of [1280, 1024, 832, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(replay).toBeVisible();
    await expect.poll(() => search.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(20);

    if (width < 1280) {
      await expect(replay.locator(".topbar-label-xl")).toBeHidden();
    } else {
      await expect(replay.locator(".topbar-label-xl")).toBeVisible();
    }
    const idleOverflow = await bar.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(idleOverflow, `viewport ${width} idle topbar overflow`).toBeLessThanOrEqual(0);

    const replayBox = (await replay.boundingBox())!;
    const searchBox = (await search.boundingBox())!;
    const clockBox = (await clock.boundingBox())!;
    expect(replayBox.x + replayBox.width, `viewport ${width} replay vs search`).toBeLessThanOrEqual(searchBox.x + 0.5);
    expect(searchBox.x + searchBox.width, `viewport ${width} search vs clock`).toBeLessThanOrEqual(clockBox.x + 0.5);

    await replay.click();
    await expect(exploreToolbar).toBeVisible();
    await expect.poll(() => search.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(1);

    if (width < 1280) {
      await expect(exploreToolbar.locator(".replay-label")).toBeHidden();
      await expect(exploreToolbar.locator("kbd.replay-w-xl")).toBeHidden();
    } else {
      await expect(exploreToolbar.locator(".replay-label")).toBeVisible();
      await expect(exploreToolbar.locator("kbd.replay-w-xl")).toBeVisible();
    }
    if (width < 1024) {
      await expect(exploreToolbar.getByTestId("explore-replay-start-tick").locator(".replay-w-lg")).toBeHidden();
    } else {
      await expect(exploreToolbar.getByTestId("explore-replay-start-tick").locator(".replay-w-lg")).toBeVisible();
    }

    const exploreTopbarOverflow = await bar.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(exploreTopbarOverflow, `viewport ${width} explore topbar overflow`).toBeLessThanOrEqual(0);

    await expect.poll(() => exploreToolbar.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0);
    const outOfBounds = await exploreToolbar.evaluate((toolbar) => {
      const box = toolbar.getBoundingClientRect();
      const offenders: string[] = [];
      for (const node of toolbar.querySelectorAll<HTMLElement>("button, kbd, .replay-label, .replay-sym, .replay-time, .replay-guide")) {
        const cs = getComputedStyle(node);
        if (cs.display === "none" || cs.visibility === "hidden") continue;
        const r = node.getBoundingClientRect();
        if (r.width === 0 && r.height === 0) continue;
        if (r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5) {
          offenders.push(`${node.className || node.tagName}(${Math.round(r.left)}..${Math.round(r.right)} vs ${Math.round(box.left)}..${Math.round(box.right)})`);
        }
      }
      return offenders;
    });
    expect(outOfBounds, `viewport ${width} explore toolbar bounds`).toEqual([]);

    await exploreToolbar.getByTestId("explore-replay-exit").click();
    await expect(exploreToolbar).toHaveCount(0);
    await expect(replay).toBeVisible();
  }
});

test("390×844 모바일에서는 데스크톱 상단 바가 숨고 PhoneHeader가 복기 탐색 툴바를 표시하며 실시간 복귀로 가격을 복원한다", async ({ page, scenario }) => {
  scenario.reply("/api/book-replay/access", { body: { available: true } });
  scenario.documents.saveUiState({ ...scenario.documents.uiState(), bookReplay: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");

  await expect(page.getByRole("toolbar", { name: "차트 도구 막대" })).toBeHidden();
  const phoneToolbar = page.getByRole("toolbar", { name: "호가 복기 툴바" });
  await expect(phoneToolbar).toBeVisible();
  await expect(phoneToolbar.getByTestId("explore-replay-guide")).toHaveText("차트를 눌러 가리키기");
  await expect(phoneToolbar.getByTestId("explore-replay-start-tick")).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);

  const priceRow = page.locator(".phone-replay-price");
  await expect.poll(() => priceRow.evaluate((el) => el.getBoundingClientRect().width)).toBeLessThanOrEqual(1);

  await phoneToolbar.getByTestId("explore-replay-exit").click();
  await expect(phoneToolbar).toHaveCount(0);
  await expect.poll(() => priceRow.evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(50);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});
