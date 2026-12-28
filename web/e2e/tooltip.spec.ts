import type { CDPSession, Page } from "@playwright/test";
import { SAVED_CHART_BASE_SETTINGS } from "../src/chart/settings";
import { cell, DEFAULT_LAYOUT_ID, expect, openChart, pauseClock, test, withFirstChart } from "./harness";

test.use({ viewport: { width: 1440, height: 900 } });

const AWAY = { x: 700, y: 450 };

async function open(page: Page) {
  await openChart(page, "/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
}

function descriptionReader(cdp: CDPSession) {
  return async (role: string, name: string): Promise<string> => {
    const { root } = await cdp.send("DOM.getDocument", { depth: 0 });
    const { nodes } = await cdp.send("Accessibility.queryAXTree", { nodeId: root.nodeId, role, accessibleName: name });
    expect(nodes, `${role} "${name}"`).toHaveLength(1);
    return String(nodes[0]!.description?.value ?? "");
  };
}

const searchButton = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" }).getByRole("button", { name: "종목·창·지표·명령 찾기", exact: true });

test("마우스를 올린 단추는 툴팁을 띄우지 않으면서 기본 title을 숨기고 접근 가능한 설명을 유지하며 떠나면 복원한다", async ({ page }) => {
  await page.clock.install();
  await open(page);
  const description = descriptionReader(await page.context().newCDPSession(page));
  const search = searchButton(page);
  const tip = page.getByRole("tooltip");
  expect(await description("button", "종목·창·지표·명령 찾기")).toBe("종목 검색 (/)");

  await pauseClock(page);
  await search.hover();
  await expect(search).not.toHaveAttribute("title");
  await page.clock.runFor(1000);
  await expect(tip).toHaveCount(0);
  expect(await description("button", "종목·창·지표·명령 찾기")).toBe("종목 검색 (/)");

  await page.mouse.move(AWAY.x, AWAY.y);
  await expect(search).toHaveAttribute("title", "종목 검색 (/)");
  expect(await description("button", "종목·창·지표·명령 찾기")).toBe("종목 검색 (/)");
});

test("키보드 초점을 옮기면 툴팁이 뜨고 Shift를 눌러 닫아도 접근 가능한 설명이 유지된다", async ({ page }) => {
  await open(page);
  const description = descriptionReader(await page.context().newCDPSession(page));
  const search = searchButton(page);
  const tip = page.getByRole("tooltip");

  await search.focus();
  await expect(tip).toHaveText("종목 검색");
  await page.keyboard.press("Shift");
  await expect(tip).toHaveCount(0);
  expect(await description("button", "종목·창·지표·명령 찾기")).toBe("종목 검색 (/)");
});

test("글자와 같은 title은 호버에서도 초점에서도 툴팁과 접근 가능한 설명을 만들지 않는다", async ({ page }) => {
  await page.clock.install();
  await open(page);
  const description = descriptionReader(await page.context().newCDPSession(page));
  await page.evaluate(() => {
    const probe = document.createElement("button");
    probe.type = "button";
    probe.title = "이름 그대로";
    probe.textContent = "이름 그대로";
    probe.style.cssText = "position:fixed;left:40px;top:40px;width:80px;height:40px;z-index:2147483647";
    document.body.append(probe);
  });
  const sameName = page.getByRole("button", { name: "이름 그대로", exact: true });
  const tip = page.getByRole("tooltip");
  await expect(sameName).toHaveAttribute("title", "이름 그대로");
  expect(await description("button", "이름 그대로")).toBe("");

  await pauseClock(page);
  await sameName.hover();
  await expect(sameName).not.toHaveAttribute("title");
  expect(await description("button", "이름 그대로")).toBe("");
  await page.clock.runFor(1000);
  await expect(tip).toHaveCount(0);
  expect(await description("button", "이름 그대로")).toBe("");

  await page.mouse.move(AWAY.x, AWAY.y);
  await expect(sameName).toHaveAttribute("title", "이름 그대로");
  await sameName.focus();
  await page.clock.runFor(1000);
  await expect(tip).toHaveCount(0);
  expect(await description("button", "이름 그대로")).toBe("");
});

test("요소가 가진 설명과 글자와 공백만 다른 title은 마우스를 올린 동안에도 올리기 전 설명 그대로다", async ({ page }) => {
  await open(page);
  const description = descriptionReader(await page.context().newCDPSession(page));
  await page.evaluate(() => {
    const own = document.createElement("button");
    own.title = "툴팁 안내";
    own.setAttribute("aria-label", "설명 가진 단추");
    own.setAttribute("aria-description", "원래 설명");
    const broken = document.createElement("button");
    broken.title = "가 나";
    broken.setAttribute("aria-label", "줄 바뀐 단추");
    broken.append("가", document.createElement("br"), "나");
    for (const [i, probe] of [own, broken].entries()) {
      probe.type = "button";
      probe.style.cssText = `position:fixed;left:${40 + i * 100}px;top:40px;width:80px;height:40px;z-index:2147483647`;
      document.body.append(probe);
    }
  });
  const cases = [{ name: "설명 가진 단추", text: "원래 설명" }, { name: "줄 바뀐 단추", text: "가 나" }];
  for (const { name, text } of cases) {
    const probe = page.getByRole("button", { name, exact: true });
    expect(await description("button", name)).toBe(text);
    await probe.hover();
    await expect(probe).not.toHaveAttribute("title");
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    expect(await description("button", name)).toBe(text);
    await page.mouse.move(AWAY.x, AWAY.y);
    await expect(probe).toHaveAttribute("title");
    expect(await description("button", name)).toBe(text);
  }
});

test("마우스를 올린 동안 화면이 쓴 aria-description은 title이 바뀌어도, 포인터가 떠난 뒤에도 그대로다", async ({ page }) => {
  await page.clock.install();
  await open(page);
  const description = descriptionReader(await page.context().newCDPSession(page));
  await page.evaluate(() => {
    const probe = document.createElement("button");
    probe.type = "button";
    probe.title = "처음 안내";
    probe.setAttribute("aria-label", "툴팁 시험 단추");
    probe.style.cssText = "position:fixed;left:40px;top:40px;width:80px;height:40px;z-index:2147483647";
    document.body.append(probe);
  });
  const probe = page.getByRole("button", { name: "툴팁 시험 단추", exact: true });

  await pauseClock(page);
  await probe.hover();
  await expect(probe).not.toHaveAttribute("title");
  await probe.evaluate((node) => node.setAttribute("aria-description", "화면 설명"));
  await probe.evaluate((node) => node.setAttribute("title", "바뀐 안내"));
  await expect(probe).not.toHaveAttribute("title");
  await page.clock.runFor(1000);
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  expect(await description("button", "툴팁 시험 단추")).toBe("화면 설명");
  await page.mouse.move(AWAY.x, AWAY.y);
  await expect(probe).toHaveAttribute("title", "바뀐 안내");
  await expect(probe).toHaveAttribute("aria-description", "화면 설명");
  expect(await description("button", "툴팁 시험 단추")).toBe("화면 설명");
});

test("마우스를 올린 동안 화면이 title을 바꾸거나 지우면 호버 툴팁 없이 포인터가 떠난 뒤의 title과 접근 가능한 설명이 그 값을 따른다", async ({ page }) => {
  await page.clock.install();
  await open(page);
  const description = descriptionReader(await page.context().newCDPSession(page));
  await page.evaluate(() => {
    const probe = document.createElement("button");
    probe.type = "button";
    probe.title = "처음 안내";
    probe.setAttribute("aria-label", "툴팁 시험 단추");
    probe.style.cssText = "position:fixed;left:40px;top:40px;width:80px;height:40px;z-index:2147483647";
    document.body.append(probe);
  });
  const probe = page.getByRole("button", { name: "툴팁 시험 단추", exact: true });
  const tip = page.getByRole("tooltip");

  await pauseClock(page);
  await probe.hover();
  await expect(probe).not.toHaveAttribute("title");
  await page.clock.runFor(1000);
  await expect(tip).toHaveCount(0);
  expect(await description("button", "툴팁 시험 단추")).toBe("처음 안내");

  await probe.evaluate((node) => node.setAttribute("title", "바뀐 안내"));
  await expect(probe).not.toHaveAttribute("title");
  await page.clock.runFor(1000);
  await expect(tip).toHaveCount(0);
  expect(await description("button", "툴팁 시험 단추")).toBe("바뀐 안내");
  await page.mouse.move(AWAY.x, AWAY.y);
  await expect(probe).toHaveAttribute("title", "바뀐 안내");

  await probe.hover();
  await expect(probe).not.toHaveAttribute("title");
  await probe.evaluate((node) => node.removeAttribute("title"));
  await page.clock.runFor(1000);
  await expect(tip).toHaveCount(0);
  expect(await description("button", "툴팁 시험 단추")).toBe("");
  await page.mouse.move(AWAY.x, AWAY.y);
  await expect(probe).not.toHaveAttribute("title");
  await probe.hover();
  await page.clock.runFor(1000);
  await expect(tip).toHaveCount(0);
});

test("차트 지표 범례의 이름에는 툴팁이 뜨지 않고 단추에는 하는 일이 뜨며, 조상에 기본 title이 남지 않으며 떠나면 복원된다", async ({ page, scenario }) => {
  const layout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...layout,
    revision: layout.revision + 1,
    windows: withFirstChart(layout, {
      symbol: "005930",
      venue: "combined",
      period: "D",
      chartSettings: {
        ...SAVED_CHART_BASE_SETTINGS,
        indicators: [
          ...SAVED_CHART_BASE_SETTINGS.indicators,
          { id: "ema20", spec: { kind: "ma", method: "ema", period: 20 }, panel: "price", visible: true, style: { colors: ["ind-5"], width: 1 } },
        ],
      },
    }),
  });
  await page.clock.install();
  await open(page);
  const row = cell(page).locator('[data-indicator-row="ema20"]');
  await expect(row).toBeVisible();
  await expect(row).not.toHaveAttribute("title");
  const name = row.locator("[data-indicator-edit]").first();
  const label = (await name.getAttribute("title")) ?? "";
  expect(label).not.toBe("");
  const tip = page.getByRole("tooltip");

  await pauseClock(page);
  await name.hover();
  await page.clock.runFor(1000);
  await expect(tip).toHaveCount(0);
  expect(await name.evaluate((node) => node.closest("[title]") !== null)).toBe(false);

  const toggle = row.locator('[data-indicator-command="toggle"]');
  await toggle.hover();
  await page.clock.runFor(1000);
  await expect(tip).toHaveText("숨기기");
  for (const [command, text] of [["settings", "설정"], ["code", "코드"], ["remove", "지우기"]] as const) {
    await row.locator(`[data-indicator-command="${command}"]`).hover();
    await page.clock.runFor(1000);
    await expect(tip).toHaveText(text);
  }
  await toggle.hover();
  expect(await toggle.evaluate((node) => node.closest("[title]") !== null)).toBe(false);

  const groupedItem = cell(page).locator('[data-indicator-group="ma:sma"] [data-indicator-edit]').first();
  const groupedLabel = (await groupedItem.getAttribute("title")) ?? "";
  expect(groupedLabel).toBe("이동평균 5");
  await groupedItem.hover();
  await page.clock.runFor(1000);
  await expect(tip).toHaveCount(0);
  expect(await groupedItem.evaluate((node) => node.closest("[title]") !== null)).toBe(false);

  await page.mouse.move(AWAY.x, AWAY.y);
  await expect(tip).toHaveCount(0);
  await expect(name).toHaveAttribute("title", label);
  await expect(toggle).toHaveAttribute("title", "숨기기");
  await expect(groupedItem).toHaveAttribute("title", groupedLabel);
});

test("중첩된 title 요소의 자식에 마우스를 올리면 조상의 기본 title도 함께 숨기고 툴팁은 뜨지 않으며 떠나면 둘 다 복원된다", async ({ page }) => {
  await page.clock.install();
  await open(page);
  await page.evaluate(() => {
    const outer = document.createElement("div");
    outer.dataset.testid = "nested-tip-outer";
    outer.title = "바깥 안내";
    outer.style.cssText = "position:fixed;left:40px;top:40px;padding:24px;z-index:2147483647";
    const inner = document.createElement("button");
    inner.type = "button";
    inner.dataset.testid = "nested-tip-inner";
    inner.title = "안쪽 안내";
    inner.textContent = "단추";
    outer.append(inner);
    document.body.append(outer);
  });
  const outer = page.getByTestId("nested-tip-outer");
  const inner = page.getByTestId("nested-tip-inner");
  const tip = page.getByRole("tooltip");

  await pauseClock(page);
  await inner.hover();
  await page.clock.runFor(1000);
  await expect(tip).toHaveCount(0);
  await expect(inner).not.toHaveAttribute("title");
  await expect(outer).not.toHaveAttribute("title");

  await outer.hover({ position: { x: 4, y: 4 } });
  await page.clock.runFor(1000);
  await expect(tip).toHaveCount(0);
  await expect(inner).toHaveAttribute("title", "안쪽 안내");
  await expect(outer).not.toHaveAttribute("title");

  await page.mouse.move(AWAY.x, AWAY.y);
  await expect(tip).toHaveCount(0);
  await expect(inner).toHaveAttribute("title", "안쪽 안내");
  await expect(outer).toHaveAttribute("title", "바깥 안내");
});
