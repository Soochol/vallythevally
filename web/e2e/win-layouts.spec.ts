import type { Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import { activateWindow, canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, firstChart, SEARCH_BUTTON_TITLE, test, pollSaved } from "./harness";

test.use({ clockStart: "20261109100000" });
const topbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });
const trigger = (page: Page) => topbar(page).getByRole("button", { name: /^레이아웃:/ });
const menu = (page: Page) => page.getByRole("menu", { name: "레이아웃", exact: true });
const listGroup = (page: Page) => menu(page).getByRole("group", { name: "레이아웃 목록", exact: true });
const layoutRadios = (page: Page) => listGroup(page).getByRole("menuitemradio");
const indicatorPanel = (page: Page) => page.getByRole("region", { name: "지표", exact: true });
async function choose(page: Page, name: string) {
  await trigger(page).click();
  await menu(page).getByRole("menuitemradio", { name, exact: true }).click();
  await expect(trigger(page)).toHaveAccessibleName(`레이아웃: ${name}`);
}
async function action(page: Page, name: string) {
  await trigger(page).click();
  await menu(page).getByRole("menuitem", { name, exact: true }).click();
}
async function arrangeAction(page: Page, name: RegExp | string) {
  await trigger(page).click();
  const group = menu(page).getByRole("group", { name: "배치", exact: true });
  await group.getByRole("menuitem", { name: typeof name === "string" ? new RegExp(`^${name}`) : name }).click();
  if (await menu(page).isVisible()) await page.keyboard.press("Escape");
}
async function expectLayoutOrder(page: Page, names: readonly string[]) {
  await expect(layoutRadios(page)).toHaveCount(names.length);
  for (const [index, name] of names.entries()) await expect(layoutRadios(page).nth(index)).toHaveAccessibleName(name);
}
async function nameLayout(page: Page, kind: "새 이름으로 저장" | "이름 바꾸기", name: string) {
  await action(page, kind);
  const popover = menu(page);
  await popover.getByRole("textbox", { name: "레이아웃 이름" }).fill(name);
  await popover.getByRole("button", { name: "저장", exact: true }).click();
  return popover;
}
async function symbol(page: Page, code: string) {
  await topbar(page).getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색", exact: true });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill(code);
  await dialog.getByRole("option").filter({ hasText: code }).click();
}

test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1440, height: 900 }); });

test("긴 레이아웃 이름도 좁은 위 막대 안에 보이고 전체 이름으로 메뉴를 연다", async ({ page, scenario }) => {
  const name = "가나다라마바사아자차카타파하가나다라마바";
  scenario.documents.saveLayout({ ...scenario.documents.layout(), name, revision: 1 });
  for (const width of [768, 800, 1024]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(trigger(page)).toHaveAccessibleName(`레이아웃: ${name}`);
    const bar = await topbar(page).boundingBox();
    for (const button of await topbar(page).getByRole("button").all()) {
      const box = await button.boundingBox();
      expect(box!.x + box!.width).toBeLessThanOrEqual(bar!.x + bar!.width + 1);
    }
    await trigger(page).click();
    await expect(menu(page).getByRole("menuitemradio", { name, exact: true })).toHaveAttribute("aria-checked", "true");
    await page.keyboard.press("Escape");
  }
});

test("새 이름 저장 전 원본에도 편집을 저장하고 이후 따로 바꾼 창·종목·봉 주기를 전환과 새로고침 뒤 지킨다", async ({ page, scenario }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await topbar(page).getByRole("button", { name: "창 더하기", exact: true }).click();
  await page.getByRole("menu", { name: "창 더하기" }).getByRole("menuitem", { name: /^차트/ }).click();
  await expect(cell(page, 2)).toBeVisible();
  await symbol(page, "005930");
  await topbar(page).getByRole("button", { name: "주", exact: true }).click();
  await expect(cell(page, 2)).toHaveAttribute("aria-label", "칸 2: 삼성전자 통합 주");
  await expect(await nameLayout(page, "새 이름으로 저장", "복기")).toBeHidden();
  expect(scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.filter((window) => window.kind === "chart")).toHaveLength(2);
  const copyId = scenario.documents.layoutSummaries().find((entry) => entry.name === "복기")!.id;
  await trigger(page).click();
  await expectLayoutOrder(page, ["기본", "복기"]);
  await expect(menu(page).getByRole("menuitemradio", { name: "복기", exact: true })).toHaveAttribute("aria-checked", "true");
  await page.keyboard.press("Escape");

  await choose(page, "기본");
  await expect(cell(page, 2)).toBeVisible();
  await page.getByRole("button", { name: "차트 2 닫기", exact: true }).click();
  await symbol(page, "000660");
  await topbar(page).getByRole("button", { name: "월", exact: true }).click();
  await choose(page, "복기");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", "칸 2: 삼성전자 통합 주");
  await cell(page, 2).click();
  await symbol(page, "086520");
  await choose(page, "기본");
  await expect(cell(page, 2)).toHaveCount(0);
  await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: SK하이닉스 통합 월");
  await choose(page, "복기");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", "칸 2: 에코프로 통합 주");
  await pollSaved(() => scenario.documents.uiPrefs().lastLayoutId).toBe(copyId);
  await page.reload();
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 복기");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", "칸 2: 에코프로 통합 주");
  expect(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID))).toMatchObject({ symbol: "000660", period: "M" });
});

test("이름 규칙과 서버 거절을 표시하고 이름 바꾸기·지우기 뒤 목록을 갱신한다", async ({ page, scenario }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await nameLayout(page, "새 이름으로 저장", "복기");
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 복기");
  const duplicate = await nameLayout(page, "이름 바꾸기", " 기본 ");
  await expect(duplicate).toContainText("같은 이름의 레이아웃이 있습니다");
  await duplicate.getByRole("textbox").fill(" ");
  await duplicate.getByRole("button", { name: "저장", exact: true }).click();
  await expect(duplicate).toContainText("1~20자");
  await duplicate.getByRole("textbox").fill("리뷰");
  scenario.reply((url, request) => url.pathname.startsWith("/api/layouts/") && request.method() === "PUT", { status: 409, body: { error: { code: "conflict", message: "서버의 이름 중복" } } });
  await duplicate.getByRole("button", { name: "저장", exact: true }).click();
  await expect(duplicate).toContainText("서버의 이름 중복");
  scenario.reply((url, request) => url.pathname.startsWith("/api/layouts/") && request.method() === "PUT", { status: 400, body: { error: { code: "bad_request", message: "서버의 이름 규칙" } } });
  await duplicate.getByRole("button", { name: "저장", exact: true }).click();
  await expect(duplicate).toContainText("서버의 이름 규칙");
  scenario.on((url, request) => url.pathname.startsWith("/api/layouts/") && request.method() === "PUT", (request) => ({ body: scenario.documents.saveLayout(request.postDataJSON()) }));
  await duplicate.getByRole("button", { name: "저장", exact: true }).click();
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 리뷰");
  await action(page, "지우기");
  await page.getByRole("button", { name: "레이아웃 지우기", exact: true }).click();
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 기본");
  await trigger(page).click();
  await expectLayoutOrder(page, ["기본"]);
  await expect(menu(page).getByRole("menuitem", { name: "지우기", exact: true })).toBeDisabled();
});

test("이 레이아웃 범위의 드로잉이 있으면 지우기를 거절하고 현재 레이아웃을 보존한다", async ({ page, scenario }) => {
  const base = scenario.documents.layout();
  const id = "01900000-0000-7000-8000-0000000000b1";
  scenario.documents.saveLayout({ ...base, id, name: "복기", revision: 1 });
  scenario.documents.saveDrawing({ id: "01900000-0000-7000-8000-0000000000d1", symbol: "005930", tool: "hline", points: [{ t: 1, price: 70_000 }], style: {}, text: null, locked: false, hidden: false, periods: null, z: 1, group: null, scope: { kind: "layout", layoutId: id }, revision: 3 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await choose(page, "복기");
  await action(page, "지우기");
  await page.getByRole("button", { name: "레이아웃 지우기", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "이 레이아웃 범위의 드로잉이 있어 지울 수 없습니다" })).toBeVisible();
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 복기");
  expect(scenario.documents.layoutSummaries()).toHaveLength(2);
});

test("서버가 더 새 저장 순서 때문에 편집을 거절하면 레이아웃을 바꾸지 않고 미저장본을 남긴다", async ({ page, scenario }) => {
  scenario.documents.saveLayout({ ...scenario.documents.layout(), id: "01900000-0000-7000-8000-0000000000b1", name: "복기", revision: 1 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  scenario.documents.saveLayout({ ...scenario.documents.layout(), revision: Date.parse("2030-01-01") });
  await topbar(page).getByRole("button", { name: "주", exact: true }).click();
  await trigger(page).click();
  await menu(page).getByRole("menuitemradio", { name: "복기", exact: true }).click();
  await expect(trigger(page)).toBeEnabled();
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 기본");
  await expect(trigger(page)).toBeFocused();
  await expect(cell(page)).toHaveAttribute("aria-label", / 주$/);
  expect(firstChart(scenario.documents.layout()).period).toBe("D");
  const draft = await page.evaluate(() => {
    const raw = localStorage.getItem("vv.unsaved.layout");
    return raw ? JSON.parse(raw).body : null;
  });
  expect(draft).toContain('"period":"W"');
});

for (const unavailable of [false, true]) {
  test(`지우기 응답을 잃어도 저장을 재개하기 전에 존재 여부를 확인한다: ${unavailable ? "확인 연결도 끊김" : "바로 확인"}`, async ({ page, scenario }) => {
    const id = "01900000-0000-7000-8000-0000000000b1";
    scenario.documents.saveLayout({ ...scenario.documents.layout(), id, name: "복기", revision: 1 });
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    let canCheck = !unavailable;
    scenario.on((url, request) => url.pathname === `/api/layouts/${DEFAULT_LAYOUT_ID}` && request.method() === "GET", () => canCheck
      ? { status: 404, body: { error: { code: "not_found", message: "레이아웃이 없습니다" } } }
      : { status: 503, body: { error: { code: "internal", message: "확인 연결 끊김" } } });
    const deletion = scenario.hold((url, request) => url.pathname === `/api/layouts/${DEFAULT_LAYOUT_ID}` && request.method() === "DELETE");
    await action(page, "지우기");
    await page.getByRole("button", { name: "레이아웃 지우기", exact: true }).click();
    await deletion.received;
    expect(scenario.documents.deleteLayout(DEFAULT_LAYOUT_ID)).toBe(true);
    await topbar(page).getByRole("button", { name: "주", exact: true }).click();
    deletion.reply({ status: 503, body: { error: { code: "internal", message: "지우기 응답 끊김" } } });
    const sourcePuts = () => scenario.requests.filter((request) => request.method() === "PUT" && new URL(request.url()).pathname === `/api/layouts/${DEFAULT_LAYOUT_ID}`);
    if (unavailable) {
      await expect(page.getByRole("status").filter({ hasText: "지우기 결과를 확인하지 못했습니다" })).toBeVisible();
      await page.clock.fastForward(70_000);
      expect(sourcePuts()).toHaveLength(0);
      canCheck = true;
      await trigger(page).click();
    }
    await expect(trigger(page)).toHaveAccessibleName("레이아웃: 복기");
    await expect(trigger(page)).toBeEnabled();
    if (unavailable) await expect(menu(page).getByRole("menuitemradio", { name: "복기", exact: true })).toBeFocused();
    await page.clock.fastForward(70_000);
    expect(sourcePuts()).toHaveLength(0);
    expect(scenario.documents.layoutSummaries().map((entry) => entry.id)).toEqual([id]);
  });
}

test("닫은 창과 가지런히 배치는 메뉴의 배치 되돌리기로 되살린다", async ({ page, scenario }) => {
  const base = scenario.documents.layout();
  const placement = { v: 1, dock: { root: { kind: "split", dir: "row", ratio: 0.3, first: { kind: "group", id: "side", tabs: ["watchlist", "screener"], active: "watchlist" }, second: { kind: "group", id: "chart", tabs: ["cell-0"], active: "cell-0" } }, floats: [] }, canvas: null };
  scenario.documents.saveLayout({ ...base, placement, revision: 1 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const before = await canvasWindow(page, "cell-0").boundingBox();
  await activateWindow(page, "스크리너");
  await page.getByRole("button", { name: "스크리너 닫기", exact: true }).click();
  await arrangeAction(page, "배치 되돌리기");
  await expect(canvasWindow(page, "screener")).toBeVisible();
  await arrangeAction(page, "가지런히");
  const chart = await canvasWindow(page, "cell-0").boundingBox();
  const side = await canvasWindow(page, "watchlist").boundingBox();
  expect(chart!.x).toBeLessThan(side!.x);
  await arrangeAction(page, "배치 되돌리기");
  const restored = await canvasWindow(page, "cell-0").boundingBox();
  expect(restored!.x).toBeCloseTo(before!.x, 0);
});

test("레이아웃 메뉴를 키보드로 열고 이동·선택·닫기와 초점 복귀를 한다", async ({ page, scenario }) => {
  scenario.documents.saveLayout({ ...scenario.documents.layout(), id: "01900000-0000-7000-8000-0000000000b1", name: "복기", revision: 1 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await trigger(page).focus();
  await page.keyboard.press("Enter");
  await expect(menu(page).getByRole("menuitemradio", { name: "기본", exact: true })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu(page).getByRole("menuitemradio", { name: "복기", exact: true })).toBeFocused();
  await page.keyboard.press("End");
  await expect(menu(page).getByRole("menuitem", { name: /^가지런히/ })).toBeFocused();
  await page.keyboard.press("Home");
  await expect(menu(page).getByRole("menuitem", { name: "이름 바꾸기", exact: true })).toBeFocused();
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowUp");
  await expect(menu(page).getByRole("menuitem", { name: /새 레이아웃.*기본/ })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(menu(page).getByRole("menuitemradio", { name: "복기", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 복기");
  await expect(trigger(page)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(menu(page)).toBeVisible();
  await expect(menu(page).getByRole("menuitemradio", { name: "복기", exact: true })).toBeFocused();
  await page.keyboard.press("1");
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 기본");
  await expect(trigger(page)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(menu(page).getByRole("menuitemradio", { name: "기본", exact: true })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();
  await expect(trigger(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(menu(page).getByRole("menuitemradio", { name: "기본", exact: true })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(menu(page)).toBeHidden();
  const openWindows = topbar(page).getByRole("button", { name: /^열린 창 \d+/ });
  await expect(menu(page)).toBeHidden();
  await expect(openWindows).toBeFocused();
});

const SECOND_LAYOUT = "01900000-0000-7000-8000-0000000000b1";

test("레이아웃 메뉴는 목록 라디오 묶음과 관리 동작만 보이고 십자선 연동 묶음은 없다", async ({ page, scenario }) => {
  scenario.documents.saveLayout({ ...scenario.documents.layout(), id: SECOND_LAYOUT, name: "복기", revision: 1 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await trigger(page).click();
  await expectLayoutOrder(page, ["기본", "복기"]);
  await expect(menu(page).getByRole("menuitemradio")).toHaveCount(2);
  await expect(menu(page).getByRole("group", { name: "십자선 연동" })).toHaveCount(0);
  await expect(listGroup(page).locator('[aria-checked="true"]')).toHaveAccessibleName("기본");
  await expect(menu(page).locator("[data-layout-preview]")).toContainText("창 3");
  await expect(menu(page).locator("[data-layout-preview]")).toContainText("차트");
  await listGroup(page).getByRole("menuitemradio", { name: "복기", exact: true }).click();
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 복기");
  await trigger(page).click();
  await expect(listGroup(page).locator('[aria-checked="true"]')).toHaveAccessibleName("복기");
});

test("↓↑는 레이아웃 목록 묶음과 관리 항목 사이를 오간다", async ({ page, scenario }) => {
  scenario.documents.saveLayout({ ...scenario.documents.layout(), id: SECOND_LAYOUT, name: "복기", revision: 1 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await trigger(page).focus();
  await page.keyboard.press("Enter");
  const list = (name: string) => listGroup(page).getByRole("menuitemradio", { name, exact: true });
  const item = (name: string) => menu(page).getByRole("menuitem", { name, exact: true });
  await expect(list("기본")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(list("복기")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu(page).getByRole("menuitem", { name: /새 레이아웃.*기본/ })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(menu(page).getByRole("menuitem", { name: /^가지런히/ })).toBeFocused();
  for (const name of ["이름 바꾸기", "새 이름으로 저장", "지우기"]) {
    await page.keyboard.press("ArrowDown");
    await expect(item(name)).toBeFocused();
  }
  for (const name of ["새 이름으로 저장", "이름 바꾸기"]) {
    await page.keyboard.press("ArrowUp");
    await expect(item(name)).toBeFocused();
  }
  await page.keyboard.press("ArrowUp");
  await expect(menu(page).getByRole("menuitem", { name: /^가지런히/ })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(menu(page).getByRole("menuitem", { name: /새 레이아웃.*기본/ })).toBeFocused();
  await page.keyboard.press("ArrowUp");
  await expect(list("복기")).toBeFocused();
});

test("레이아웃 목록을 읽지 못해도 버튼에 초점을 돌려 키보드로 다시 연다", async ({ page, scenario }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const reading = scenario.hold("/api/layouts");
  await trigger(page).focus();
  await page.keyboard.press("Enter");
  await reading.received;
  await expect(trigger(page)).toBeDisabled();
  reading.reply({ status: 503, body: { error: { code: "internal", message: "목록 연결 끊김" } } });
  await expect(page.getByRole("status").filter({ hasText: "목록 연결 끊김" })).toBeVisible();
  await expect(trigger(page)).toBeFocused();
  scenario.reply("/api/layouts", { body: scenario.documents.layoutSummaries() });
  await page.keyboard.press("Enter");
  await expect(menu(page).getByRole("menuitemradio").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(trigger(page)).toBeFocused();
});

for (const outcome of ["취소", "거절", "성공"] as const) {
  test(`지우기 확인을 키보드로 마친 뒤 레이아웃 버튼에 초점을 돌린다: ${outcome}`, async ({ page, scenario }) => {
    scenario.documents.saveLayout({ ...scenario.documents.layout(), id: "01900000-0000-7000-8000-0000000000b1", name: "복기", revision: 1 });
    if (outcome === "거절") scenario.documents.saveDrawing({ id: "01900000-0000-7000-8000-0000000000d1", symbol: "005930", tool: "hline", points: [{ t: 1, price: 70_000 }], style: {}, text: null, locked: false, hidden: false, periods: null, z: 1, group: null, scope: { kind: "layout", layoutId: DEFAULT_LAYOUT_ID }, revision: 3 });
    await page.goto("/");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await trigger(page).focus();
    await page.keyboard.press("Enter");
    await expect(menu(page).getByRole("menuitemradio").first()).toBeFocused();
    await page.keyboard.press("ArrowUp");
    await expect(menu(page).getByRole("menuitem", { name: "지우기", exact: true })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog").getByRole("button", { name: "취소", exact: true })).toBeFocused();
    if (outcome === "취소") await page.keyboard.press("Escape");
    else {
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
    }
    await expect(page.getByRole("dialog")).toBeHidden();
    if (outcome === "거절") await expect(page.getByRole("status").filter({ hasText: "드로잉이 있어 지울 수 없습니다" })).toBeVisible();
    await expect(trigger(page)).toHaveAccessibleName(`레이아웃: ${outcome === "성공" ? "복기" : "기본"}`);
    await expect(trigger(page)).toBeFocused();
    expect(scenario.documents.layoutSummaries()).toHaveLength(outcome === "성공" ? 1 : 2);
  });
}

test("이름 입력을 키보드로 저장·취소하고 서버가 거절해도 초점을 유지한다", async ({ page, scenario }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const open = async (kind: "새 이름으로 저장" | "이름 바꾸기") => {
    await expect(trigger(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(menu(page).getByRole("menuitemradio").first()).toBeFocused();
    await page.keyboard.press("Home");
    if (kind === "새 이름으로 저장") await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    const popover = menu(page);
    await expect(popover.getByRole("textbox", { name: "레이아웃 이름" })).toBeFocused();
    return popover;
  };
  await trigger(page).focus();
  const renamed = await open("이름 바꾸기");
  await renamed.getByRole("textbox", { name: "레이아웃 이름" }).fill("키보드1");
  await page.keyboard.press("Enter");
  await expect(renamed).toBeHidden();
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 키보드1");
  await expect(trigger(page)).toBeFocused();
  await expect(page.getByRole("contentinfo")).toContainText("저장됨");
  for (const kind of ["이름 바꾸기", "새 이름으로 저장"] as const) {
    const cancelled = await open(kind);
    await page.keyboard.press("Escape");
    await expect(cancelled).toBeVisible();
    await expect(cancelled.getByRole("textbox", { name: "레이아웃 이름" })).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(cancelled).toBeHidden();
    await expect(trigger(page)).toBeFocused();
    const rejected = await open(kind);
    await rejected.getByRole("textbox", { name: "레이아웃 이름" }).fill(" ");
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.keyboard.press("Enter");
      await expect(rejected).toContainText("1~20자");
      await expect(rejected.getByRole("textbox", { name: "레이아웃 이름" })).toHaveAttribute("aria-invalid", "true");
      await expect(rejected.getByRole("textbox", { name: "레이아웃 이름" })).toBeFocused();
    }
    await rejected.getByRole("textbox", { name: "레이아웃 이름" }).fill("거절된 이름");
    const putCountBefore = scenario.requests.filter((request) => request.method() === "PUT" && new URL(request.url()).pathname.startsWith("/api/layouts/")).length;
    scenario.reply((url, request) => url.pathname.startsWith("/api/layouts/") && request.method() === "PUT", { status: 409, body: { error: { code: "conflict", message: "서버에서 거절했습니다" } } });
    for (let attempt = 0; attempt < 2; attempt++) {
      await page.keyboard.press("Enter");
      await expect.poll(() => scenario.requests.filter((request) => request.method() === "PUT" && new URL(request.url()).pathname.startsWith("/api/layouts/")).length).toBe(putCountBefore + attempt + 1);
      await expect(rejected.getByRole("button", { name: "저장", exact: true })).toBeEnabled();
      await expect(rejected).toContainText("서버에서 거절했습니다");
      await expect(rejected.getByRole("textbox", { name: "레이아웃 이름" })).toBeFocused();
      await expect(rejected.getByRole("textbox", { name: "레이아웃 이름" })).toHaveValue("거절된 이름");
    }
    await page.keyboard.press("Escape");
    await expect(rejected).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(rejected).toBeHidden();
    await expect(trigger(page)).toBeFocused();
  }
});

test("새 이름 저장으로 화면을 바꾸는 동안 입력과 거절 사유를 지키고 완료 뒤 버튼에 초점을 돌린다", async ({ page, scenario }) => {
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await action(page, "새 이름으로 저장");
  const popover = menu(page);
  await popover.getByRole("textbox", { name: "레이아웃 이름" }).fill("복기");
  scenario.reply((url, request) => url.pathname.startsWith("/api/layouts/") && request.method() === "PUT", { status: 409, body: { error: { code: "conflict", message: "다시 저장하세요" } } });
  await page.keyboard.press("Enter");
  await expect(popover).toContainText("다시 저장하세요");
  await expect(popover.getByRole("textbox", { name: "레이아웃 이름" })).toBeFocused();
  scenario.on((url, request) => url.pathname.startsWith("/api/layouts/") && request.method() === "PUT", (request) => ({ body: scenario.documents.saveLayout(request.postDataJSON()) }));
  const listing = scenario.hold("/api/layouts");
  await page.keyboard.press("Enter");
  await listing.received;
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 복기");
  await expect(popover.getByRole("textbox", { name: "레이아웃 이름" })).toBeDisabled();
  await expect(popover.getByRole("textbox", { name: "레이아웃 이름" })).toHaveValue("복기");
  await expect(popover).toContainText("다시 저장하세요");
  listing.reply({ body: scenario.documents.layoutSummaries() });
  await expect(popover).toBeHidden();
  await expect(trigger(page)).toBeFocused();
});

test("같은 창 id를 가진 레이아웃으로 바꾸면 지표 창의 검색과 미리보기 초안을 비운다", async ({ page, scenario }) => {
  const base = scenario.documents.layout();
  const withPanel: Layout = { ...base, windows: [...base.windows, { id: "indicators", kind: "indicators", link: null }], placement: {}, revision: 1 };
  scenario.documents.saveLayout(withPanel);
  scenario.documents.saveLayout({ ...withPanel, id: "01900000-0000-7000-8000-0000000000b1", name: "복기" });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await activateWindow(page, "지표");
  const search = indicatorPanel(page).getByRole("combobox", { name: "지표·비교 찾기" });
  await search.fill("이평 9");
  await expect(indicatorPanel(page).getByRole("option", { name: "이동평균 단순 9 더하기", exact: true })).toBeVisible();
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(1);
  await choose(page, "복기");
  await activateWindow(page, "지표");
  await expect(search).toHaveValue("");
  await expect(indicatorPanel(page).getByRole("option", { name: "이동평균 단순 9 더하기", exact: true })).toHaveCount(0);
  await expect(cell(page).locator("[data-indicator-row]").filter({ hasText: "이동평균 단순 9" })).toHaveCount(0);
});

for (const roundTrip of [false, true]) {
  test(`이전 레이아웃의 주소 종목 조회는 전환 뒤 적용하지 않는다: ${roundTrip ? "원래 레이아웃으로 돌아옴" : "다른 레이아웃"}`, async ({ page, scenario }) => {
    const id = "01900000-0000-7000-8000-0000000000b1";
    scenario.documents.saveLayout({ ...scenario.documents.layout(), id, name: "복기", revision: 1 });
    const pending = scenario.hold("/api/symbols/005930");
    await page.goto("/?symbol=005930&period=W");
    await pending.received;
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await choose(page, "복기");
    if (roundTrip) await choose(page, "기본");
    const response = page.waitForResponse((value) => new URL(value.url()).pathname === "/api/symbols/005930");
    pending.reply({ body: scenario.market.symbols.find((info) => info.code === "005930") });
    await (await response).finished();
    await page.clock.fastForward(5000);
    await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 코스피 일");
    expect(firstChart(scenario.documents.layout(roundTrip ? DEFAULT_LAYOUT_ID : id))).toMatchObject({ symbol: "IDX:001", period: "D" });
  });
}

test("연결 없이 기본 화면으로 열면 레이아웃 메뉴가 비활성이다", async ({ page, scenario }) => {
  scenario.reply("/api/ui-state", { status: 503, body: { error: { code: "internal", message: "연결 끊김" } } });
  await page.goto("/");
  await expect(trigger(page)).toBeDisabled();
  await expect(page.getByRole("status").filter({ hasText: "서버에 연결하지 못해 기본 화면으로 열었습니다" }).first()).toBeVisible();
});

test("다른 레이아웃을 가리키거나 포커스하면 구성 미리보기를 한 번 받아 캐시한다", async ({ page, scenario }) => {
  const base = scenario.documents.layout();
  const otherId = "01900000-0000-7000-8000-0000000000c1";
  const otherLayout: Layout = {
    ...base,
    id: otherId,
    name: "스캘핑",
    windows: [
      ...base.windows.filter((window) => window.kind === "chart"),
      { id: "book", kind: "book", link: null },
      { id: "trades", kind: "trades", link: null },
      { id: "whale", kind: "whale", link: null },
    ],
    placement: { v: 1, dock: null, canvas: null },
    revision: 2,
  };
  scenario.documents.saveLayout(otherLayout);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const previewRequests = () => scenario.requests.filter((request) => request.method() === "GET" && new URL(request.url()).pathname === `/api/layouts/${otherId}`);
  const held = scenario.hold((url, request) => request.method() === "GET" && url.pathname === `/api/layouts/${otherId}`);

  await trigger(page).click();
  const preview = menu(page).locator("[data-layout-preview]");
  await expect(preview).toContainText("기본");
  await expect(preview).toContainText("창 3");
  expect(previewRequests()).toHaveLength(0);

  await listGroup(page).getByRole("menuitemradio", { name: "스캘핑", exact: true }).hover();
  await expect(preview).toContainText("스캘핑");
  await expect(preview).not.toContainText("창 4");
  await held.received;
  held.reply({ body: scenario.documents.layout(otherId) });

  await expect(preview).toContainText("창 4");
  await expect(preview).toContainText("10호가");
  await expect(preview).toContainText("고래 체결");
  expect(previewRequests()).toHaveLength(1);

  await listGroup(page).getByRole("menuitemradio", { name: "기본", exact: true }).hover();
  await expect(preview).toContainText("창 3");

  await listGroup(page).getByRole("menuitemradio", { name: "스캘핑", exact: true }).hover();
  await expect(preview).toContainText("창 4");
  await expect(preview).toContainText("고래 체결");
  expect(previewRequests()).toHaveLength(1);
});

test("상단 작업영역 묶음 포커스 링·긴 이름 한 줄 유지·6줄 목록 키보드 스크롤이 동작한다", async ({ page, scenario }) => {
  const base = scenario.documents.layout();
  const longName = "가나다라마바사아자차카타파하가나다라마바";
  scenario.documents.saveLayout({ ...base, name: longName, revision: 1 });
  for (let i = 2; i <= 9; i += 1) {
    scenario.documents.saveLayout({
      ...base,
      id: `01900000-0000-7000-8000-0000000009${String(i).padStart(2, "0")}`,
      name: `레이아웃 ${i}`,
      revision: 1,
    });
  }

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await page.evaluate(() => {
    document.documentElement.setAttribute("data-style", "bento");
  });
  const pillOverflow = await page.locator(".ws-cluster .ws-pill").evaluate((el) => getComputedStyle(el).overflow);
  expect(pillOverflow).toBe("visible");

  await trigger(page).focus();
  await page.keyboard.press("Enter");
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger(page)).toBeFocused();
  const pillStyle = await trigger(page).evaluate((el) => {
    const s = getComputedStyle(el);
    return { outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth };
  });
  expect(pillStyle.outlineStyle).toBe("solid");
  expect(pillStyle.outlineWidth).toBe("2px");

  await page.keyboard.press("Enter");
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Tab");
  const openWindowsBtn = topbar(page).getByRole("button", { name: /^열린 창/ });
  await expect(openWindowsBtn).toBeFocused();
  const chipStyle = await openWindowsBtn.evaluate((el) => {
    const s = getComputedStyle(el);
    return { radius: s.borderRadius, outlineStyle: s.outlineStyle, outlineWidth: s.outlineWidth };
  });
  expect(chipStyle.radius).toBe("0px");
  expect(chipStyle.outlineStyle).toBe("solid");
  expect(chipStyle.outlineWidth).toBe("2px");

  await trigger(page).click();
  await expect(menu(page)).toBeVisible();

  const kbdBorderWidth = await menu(page).locator("kbd.ws-idx").first().evaluate((el) => getComputedStyle(el).borderTopWidth);
  expect(kbdBorderWidth).toBe("1px");

  const wideBg = await menu(page).locator(".ws-mm-box[data-wide]").first().evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(wideBg).not.toContain("/");
  expect(wideBg).not.toMatch(/^rgba\(/);

  const curRowMetrics = await menu(page).evaluate((el) => {
    const info = el.querySelector<HTMLElement>(".ws-cur-info")!.getBoundingClientRect();
    const acts = el.querySelector<HTMLElement>(".ws-cur-acts")!.getBoundingClientRect();
    const nameEl = el.querySelector<HTMLElement>(".ws-cur-name")!;
    return {
      actsTop: acts.top,
      infoBottom: info.bottom,
      nameScrollW: nameEl.scrollWidth,
      nameClientW: nameEl.clientWidth,
    };
  });
  expect(curRowMetrics.actsTop).toBeLessThan(curRowMetrics.infoBottom);
  expect(curRowMetrics.nameScrollW).toBeGreaterThan(curRowMetrics.nameClientW);

  const list = listGroup(page);
  for (let i = 0; i < 8; i += 1) {
    await page.keyboard.press("ArrowDown");
  }
  const focusedInView = await list.evaluate((el) => {
    const active = document.activeElement as HTMLElement | null;
    if (!active) return null;
    const listRect = el.getBoundingClientRect();
    const itemRect = active.getBoundingClientRect();
    return {
      scrollTop: el.scrollTop,
      topOk: itemRect.top >= listRect.top - 1,
      bottomOk: itemRect.bottom <= listRect.bottom + 1,
    };
  });
  expect(focusedInView).not.toBeNull();
  expect(focusedInView!.scrollTop).toBeGreaterThan(0);
  expect(focusedInView!.topOk).toBe(true);
  expect(focusedInView!.bottomOk).toBe(true);

  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1024, height: 640 });
  for (const density of ["normal", "max"]) {
    await page.evaluate((value) => {
      document.documentElement.setAttribute("data-density", value);
    }, density);
    await trigger(page).click();
    await expect(menu(page)).toBeVisible();
    const barBox = (await topbar(page).boundingBox())!;
    const menuBox = (await menu(page).boundingBox())!;
    expect(menuBox.y, `${density} menu below topbar`).toBeGreaterThanOrEqual(barBox.y + barBox.height - 0.5);

    await menu(page).getByRole("menuitem", { name: "이름 바꾸기", exact: true }).click();
    await menu(page).getByRole("textbox", { name: "레이아웃 이름" }).fill(" ");
    await menu(page).getByRole("button", { name: "저장", exact: true }).click();
    await expect(menu(page)).toContainText("1~20자");
    const layoutMetrics = await menu(page).evaluate((el) => {
      const popRect = el.getBoundingClientRect();
      const footRect = el.querySelector<HTMLElement>(".ws-foot")!.getBoundingClientRect();
      return {
        top: popRect.top,
        bottom: popRect.bottom,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        footBottom: footRect.bottom,
      };
    });
    expect(layoutMetrics.top, `${density} expanded below topbar`).toBeGreaterThanOrEqual(barBox.y + barBox.height - 0.5);
    expect(layoutMetrics.bottom, `${density} expanded inside viewport`).toBeLessThanOrEqual(640);
    expect(layoutMetrics.scrollHeight, `${density} no outer scroll`).toBeLessThanOrEqual(layoutMetrics.clientHeight + 1);
    expect(layoutMetrics.footBottom, `${density} foot not clipped`).toBeLessThanOrEqual(layoutMetrics.bottom + 0.5);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(menu(page)).toBeHidden();
  }

  await page.setViewportSize({ width: 1024, height: 410 });
  await page.evaluate(() => {
    document.documentElement.setAttribute("data-density", "max");
  });
  await trigger(page).click();
  await expect(menu(page)).toBeVisible();
  await menu(page).getByRole("menuitem", { name: "이름 바꾸기", exact: true }).click();
  await menu(page).getByRole("textbox", { name: "레이아웃 이름" }).fill(" ");
  await menu(page).getByRole("button", { name: "저장", exact: true }).click();
  await expect(menu(page)).toContainText("1~20자");

  const shortMetrics = await menu(page).evaluate((el) => {
    const popRect = el.getBoundingClientRect();
    const listRect = el.querySelector<HTMLElement>(".ws-list")!.getBoundingClientRect();
    const col = el.querySelector<HTMLElement>(".ws-col")!;
    const newGroup = el.querySelector<HTMLElement>(".ws-new-group")!;
    const footRect = el.querySelector<HTMLElement>(".ws-foot")!.getBoundingClientRect();
    col.scrollTop = col.scrollHeight;
    const newGroupAfterScroll = newGroup.getBoundingClientRect();
    const colRect = col.getBoundingClientRect();
    return {
      listHeight: Math.round(listRect.height),
      newGroupBottomAfterScroll: Math.round(newGroupAfterScroll.bottom),
      colBottom: Math.round(colRect.bottom),
      footBottom: Math.round(footRect.bottom),
      popBottom: Math.round(popRect.bottom),
    };
  });
  expect(shortMetrics.listHeight).toBeGreaterThanOrEqual(30);
  expect(shortMetrics.newGroupBottomAfterScroll).toBeLessThanOrEqual(shortMetrics.colBottom + 1);
  expect(shortMetrics.footBottom).toBeLessThanOrEqual(shortMetrics.popBottom + 1);
});
