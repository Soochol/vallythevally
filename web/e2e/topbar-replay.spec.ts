import { expect, test } from "./harness";

test.use({ viewport: { width: 1440, height: 900 } });

test("상단 바 호가 복기 버튼이 종목 검색 왼쪽에 놓이고 heartbeat 애니메이션과 정적 외곽선이 동작한다", async ({ page, scenario }) => {
  scenario.reply("/api/book-replay/access", { body: { available: true } });
  await page.goto("/");

  const bar = page.getByRole("toolbar", { name: "차트 도구 막대" });
  const slot = bar.locator(".topbar-search-slot");
  const replay = slot.getByRole("button", { name: "호가 복기", exact: true });
  const search = slot.locator(".shell-search");

  await expect(replay).toBeVisible();
  await expect(replay).toHaveText("호가 복기");
  await expect(replay).toHaveAttribute("title", "호가 복기");
  await expect(replay).toHaveAttribute("aria-pressed", "false");

  const replayBox = (await replay.boundingBox())!;
  const searchBox = (await search.boundingBox())!;
  expect(replayBox.x + replayBox.width).toBeLessThanOrEqual(searchBox.x);
  expect(searchBox.x - (replayBox.x + replayBox.width)).toBeLessThanOrEqual(16);
  const replayCenterY = replayBox.y + replayBox.height / 2;
  const searchCenterY = searchBox.y + searchBox.height / 2;
  expect(Math.abs(replayCenterY - searchCenterY)).toBeLessThanOrEqual(2);

  const animatedStyle = await replay.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      animationName: cs.animationName,
      animationIterationCount: cs.animationIterationCount,
      borderTopWidth: cs.borderTopWidth,
      borderBottomWidth: cs.borderBottomWidth,
      borderTopColor: cs.borderTopColor,
    };
  });
  expect(animatedStyle.animationName).toBe("book-replay-heartbeat");
  expect(animatedStyle.animationIterationCount).toBe("infinite");
  expect(animatedStyle.borderTopWidth).toBe("1px");
  expect(animatedStyle.borderBottomWidth).toBe("1px");
  expect(animatedStyle.borderTopColor).not.toBe("rgba(0, 0, 0, 0)");

  await replay.click();
  await expect(replay).toHaveAttribute("aria-pressed", "true");
  await expect(replay).toHaveAccessibleDescription("호가 복기 끄기 (포인터 탐색 중)");
  const activeBorder = await replay.evaluate((el) => {
    const cs = getComputedStyle(el);
    return { top: cs.borderTopColor, bottom: cs.borderBottomColor };
  });
  expect(activeBorder.top).not.toBe("rgba(0, 0, 0, 0)");
  expect(activeBorder.bottom).not.toBe("rgba(0, 0, 0, 0)");

  await page.emulateMedia({ reducedMotion: "reduce" });
  const reducedStyle = await replay.evaluate((el) => {
    const cs = getComputedStyle(el);
    return {
      animationName: cs.animationName,
      boxShadow: cs.boxShadow,
      borderTopWidth: cs.borderTopWidth,
      borderTopColor: cs.borderTopColor,
    };
  });
  expect(reducedStyle.animationName).toBe("none");
  expect(reducedStyle.boxShadow).toBe("none");
  expect(reducedStyle.borderTopWidth).toBe("1px");
  expect(reducedStyle.borderTopColor).not.toBe("rgba(0, 0, 0, 0)");
});

test("좁은 데스크톱 폭과 모바일에서 호가 복기 버튼이 검색 UI와 겹치거나 넘치지 않는다", async ({ page, scenario }) => {
  scenario.reply("/api/book-replay/access", { body: { available: true } });
  await page.goto("/");

  const bar = page.getByRole("toolbar", { name: "차트 도구 막대" });
  const replay = bar.getByRole("button", { name: "호가 복기", exact: true });
  const search = bar.locator(".shell-search");
  const clock = bar.getByTestId("topbar-clock");

  for (const width of [1280, 1024, 832, 768]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(replay).toBeVisible();
    if (width < 1280) {
      await expect(replay.locator(".topbar-label-xl")).toBeHidden();
    } else {
      await expect(replay.locator(".topbar-label-xl")).toBeVisible();
    }
    const overflow = await bar.evaluate((el) => el.scrollWidth - el.clientWidth);
    expect(overflow, `viewport ${width} topbar overflow`).toBeLessThanOrEqual(0);

    const replayBox = (await replay.boundingBox())!;
    const searchBox = (await search.boundingBox())!;
    const clockBox = (await clock.boundingBox())!;
    expect(replayBox.x + replayBox.width, `viewport ${width} replay vs search`).toBeLessThanOrEqual(searchBox.x + 0.5);
    expect(searchBox.width, `viewport ${width} search width`).toBeGreaterThan(20);
    expect(searchBox.x + searchBox.width, `viewport ${width} search vs clock`).toBeLessThanOrEqual(clockBox.x + 0.5);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(bar).toBeHidden();
});
