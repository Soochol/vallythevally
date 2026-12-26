import type { Page } from "@playwright/test";
import type { Layout } from "../src/api/generated/Layout";
import { expectSaved, activateWindow, canvasWindow, cell, DEFAULT_LAYOUT_ID, expect, firstChart, pickChartPeriod, SEARCH_BUTTON_TITLE, test, pollSaved } from "./harness";
import { clickWindowAction } from "./window-grab";
import { runCommand } from "./fixtures/layout-commands";
import { serveEmptyProgramTrades, serveEmptyTrades } from "./fixtures/empty-trades";
import { layoutTrigger, overview, pickedLayoutName, openOverview, closeOverview, addWindow, layoutCards, layoutCard, openLayoutCard, chooseLayout, createLayout, layoutAction, saveLayoutAs } from "./workspace-overview";

test.use({ clockStart: "20261109100000" });
const topbar = (page: Page) => page.getByRole("toolbar", { name: "차트 도구 막대" });
const trigger = layoutTrigger;
const menu = overview;
const choose = chooseLayout;
const action = layoutAction;
async function expectLayoutOrder(page: Page, names: readonly string[]) {
  await expect(layoutCards(page)).toHaveCount(names.length);
  for (const [index, name] of names.entries()) await expect(layoutCards(page).nth(index).locator(".ov-name")).toHaveText(name);
}
async function nameLayout(page: Page, kind: "다른 이름으로 저장" | "이름 바꾸기", name: string) {
  await action(page, kind);
  const popover = menu(page);
  await popover.getByRole("textbox", { name: "레이아웃 이름" }).fill(name);
  await popover.getByRole("button", { name: "저장", exact: true }).click();
  return popover;
}
async function saveLayoutByKey(page: Page) {
  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && new URL(r.url()).pathname.startsWith("/api/layouts/") && r.ok());
  await page.keyboard.press("Control+s");
  await saved;
}
const layoutPuts = (scenario: { requests: readonly { method(): string; url(): string }[] }, id?: string) =>
  scenario.requests.filter((r) => {
    if (r.method() !== "PUT") return false;
    const path = new URL(r.url()).pathname;
    return id ? path === `/api/layouts/${id}` : path.startsWith("/api/layouts/");
  });
async function symbol(page: Page, code: string) {
  await topbar(page).getByTitle(SEARCH_BUTTON_TITLE).click();
  const dialog = page.getByRole("dialog", { name: "종목 검색", exact: true });
  await dialog.getByRole("combobox", { name: "종목 검색" }).fill(code);
  await dialog.getByRole("option").filter({ hasText: code }).click();
}

test.beforeEach(async ({ page }) => { await page.setViewportSize({ width: 1440, height: 900 }); });

test("긴 레이아웃 이름도 좁은 화면의 펼쳐 보기 안에 들어온다", async ({ page, scenario }) => {
  const name = "가나다라마바사아자차카타파하가나다라마바";
  scenario.documents.saveLayout({ ...scenario.documents.layout(), name, revision: 1 });
  for (const width of [768, 800, 1024]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await expect(trigger(page)).toHaveAccessibleName(`레이아웃: ${name}`);
    await openOverview(page);
    await expect(layoutCard(page, name)).toHaveAttribute("aria-current", "true");
    const area = (await menu(page).boundingBox())!;
    const label = (await layoutCard(page, name).boundingBox())!;
    expect(label.x).toBeGreaterThanOrEqual(area.x);
    expect(label.x + label.width).toBeLessThanOrEqual(area.x + area.width);
    await closeOverview(page);
  }
});

test("다른 이름으로 저장은 초안을 새 레이아웃으로 저장하고 원본은 마지막 저장 판 그대로 남긴다", async ({ page, scenario }) => {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await addWindow(page, /^차트/);
  await expect(cell(page, 2)).toBeVisible();
  await symbol(page, "005930");
  await pickChartPeriod(page, "주", 2);
  await expect(cell(page, 2)).toHaveAttribute("aria-label", "칸 2: 삼성전자 통합 주");
  await expect(trigger(page)).toHaveAttribute("data-layout-dirty", "true");
  expect(layoutPuts(scenario, DEFAULT_LAYOUT_ID)).toHaveLength(0);

  await expect(await nameLayout(page, "다른 이름으로 저장", "복기")).toBeHidden();
  expect(layoutPuts(scenario, DEFAULT_LAYOUT_ID)).toHaveLength(0);
  expect(scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.filter((window) => window.kind === "chart")).toHaveLength(1);
  const copyId = scenario.documents.layoutSummaries().find((entry) => entry.name === "복기")!.id;
  expect(scenario.documents.layout(copyId).windows.filter((window) => window.kind === "chart")).toHaveLength(2);
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 복기");
  await expect(trigger(page)).not.toHaveAttribute("data-layout-dirty");

  await trigger(page).click();
  await expectLayoutOrder(page, ["기본", "복기"]);
  await expect(layoutCard(page, "복기")).toHaveAttribute("aria-current", "true");
  await closeOverview(page);

  await choose(page, "기본");
  await expect(cell(page, 2)).toHaveCount(0);
  await expect(trigger(page)).not.toHaveAttribute("data-layout-dirty");

  await choose(page, "복기");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", "칸 2: 삼성전자 통합 주");
  await pollSaved(() => scenario.documents.uiPrefs().lastLayoutId).toBe(copyId);
  await page.reload();
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 복기");
  await expect(cell(page, 2)).toHaveAttribute("aria-label", "칸 2: 삼성전자 통합 주");
});

test("이름 규칙과 서버 거절을 표시하고 이름 바꾸기·지우기 뒤 목록을 갱신한다", async ({ page, scenario }) => {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await saveLayoutAs(page, "복기");
  const duplicate = await nameLayout(page, "이름 바꾸기", " 기본 ");
  await expect(duplicate).toContainText("같은 이름의 레이아웃이 있습니다");
  await duplicate.getByRole("textbox", { name: "레이아웃 이름" }).fill(" ");
  await duplicate.getByRole("button", { name: "저장", exact: true }).click();
  await expect(duplicate).toContainText("1~20자");
  await duplicate.getByRole("textbox", { name: "레이아웃 이름" }).fill("리뷰");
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
  await expect(menu(page).getByRole("button", { name: "지우기", exact: true })).toBeDisabled();
});

test("이 레이아웃 범위의 드로잉이 있으면 지우기를 거절하고 현재 레이아웃을 보존한다", async ({ page, scenario }) => {
  const base = scenario.documents.layout();
  const id = "01900000-0000-7000-8000-0000000000b1";
  scenario.documents.saveLayout({ ...base, id, name: "복기", revision: 1 });
  scenario.documents.saveDrawing({ id: "01900000-0000-7000-8000-0000000000d1", symbol: "005930", tool: "hline", points: [{ t: 1, price: 70_000 }], style: {}, text: null, locked: false, hidden: false, periods: null, z: 1, group: null, scope: { kind: "layout", layoutId: id }, revision: 3 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await choose(page, "복기");
  await action(page, "지우기");
  await page.getByRole("button", { name: "레이아웃 지우기", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "이 레이아웃 범위의 드로잉이 있어 지울 수 없습니다" })).toBeVisible();
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 복기");
  expect(scenario.documents.layoutSummaries()).toHaveLength(2);
});

test("서버에 더 새 판이 있을 때 저장하면 충돌 확인창이 뜨고 덮어쓰기와 서버 판 열기가 각각 동작한다", async ({ page, scenario }) => {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await addWindow(page, /^체결/);
  await expect(canvasWindow(page, "trades")).toBeVisible();
  await expect(trigger(page)).toHaveAttribute("data-layout-dirty", "true");

  const serverLayout = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({
    ...serverLayout,
    windows: [...serverLayout.windows, { id: "program", link: null, kind: "program" }],
    revision: Date.parse("2030-01-01"),
  });

  await trigger(page).click();
  await menu(page).getByRole("button", { name: "저장", exact: true }).click();
  const conflictDialog = page.getByRole("alertdialog");
  await expect(conflictDialog).toBeVisible();
  await expect(conflictDialog).toContainText("다른 곳에서 먼저 저장한 레이아웃이 있습니다");
  await conflictDialog.getByRole("button", { name: "서버 판 열기", exact: true }).click();
  await expect(conflictDialog).toBeHidden();
  await expect(canvasWindow(page, "program")).toBeVisible();
  await expect(canvasWindow(page, "trades")).toHaveCount(0);
  await expect(trigger(page)).not.toHaveAttribute("data-layout-dirty");

  await addWindow(page, /^체결/);
  await expect(canvasWindow(page, "trades")).toBeVisible();
  const nextServer = scenario.documents.layout(DEFAULT_LAYOUT_ID);
  scenario.documents.saveLayout({ ...nextServer, revision: nextServer.revision + 100 });

  await page.keyboard.press("Control+s");
  await expect(conflictDialog).toBeVisible();
  const overwriteSaved = page.waitForResponse((r) => r.request().method() === "PUT" && new URL(r.url()).pathname === `/api/layouts/${DEFAULT_LAYOUT_ID}` && r.ok());
  await conflictDialog.getByRole("button", { name: "덮어쓰기", exact: true }).click();
  await overwriteSaved;
  await expect(conflictDialog).toBeHidden();
  await expect(trigger(page)).not.toHaveAttribute("data-layout-dirty");
  expect(scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.some((w) => w.kind === "trades")).toBe(true);
});

for (const unavailable of [false, true]) {
  test(`지우기 응답을 잃어도 저장을 재개하기 전에 존재 여부를 확인한다: ${unavailable ? "확인 연결도 끊김" : "바로 확인"}`, async ({ page, scenario }) => {
    const id = "01900000-0000-7000-8000-0000000000b1";
    scenario.documents.saveLayout({ ...scenario.documents.layout(), id, name: "복기", revision: 1 });
    await page.goto("/chart");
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
    await pickChartPeriod(page, "주");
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
    if (unavailable) await expect(layoutCard(page, "복기")).toHaveAttribute("aria-current", "true");
    await page.clock.fastForward(70_000);
    expect(sourcePuts()).toHaveLength(0);
    expect(scenario.documents.layoutSummaries().map((entry) => entry.id)).toEqual([id]);
  });
}

test("닫은 창과 가지런히 놓기는 명령 찾기의 배치 되돌리기로 되살린다", async ({ page, scenario }) => {
  const base = scenario.documents.layout();
  const placement = { v: 1, dock: { root: { kind: "split", dir: "row", ratio: 0.3, first: { kind: "group", id: "side", tabs: ["watchlist", "screener"], active: "watchlist" }, second: { kind: "group", id: "chart", tabs: ["cell-0"], active: "cell-0" } }, floats: [] }, canvas: null };
  scenario.documents.saveLayout({ ...base, placement, revision: 1 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const before = await canvasWindow(page, "cell-0").boundingBox();
  await activateWindow(page, "스크리너");
  await clickWindowAction(page.getByRole("button", { name: "스크리너 닫기", exact: true }));
  await runCommand(page, "배치 되돌리기");
  await expect(canvasWindow(page, "screener")).toBeVisible();
  await runCommand(page, "가지런히 놓기");
  const chart = await canvasWindow(page, "cell-0").boundingBox();
  const side = await canvasWindow(page, "watchlist").boundingBox();
  expect(chart!.x).toBeLessThan(side!.x);
  await runCommand(page, "배치 되돌리기");
  const restored = await canvasWindow(page, "cell-0").boundingBox();
  expect(restored!.x).toBeCloseTo(before!.x, 0);
});

test("펼쳐 보기를 키보드로 열고 고르고 닫으며 초점이 차트 단추로 돌아온다", async ({ page, scenario }) => {
  scenario.documents.saveLayout({ ...scenario.documents.layout(), id: "01900000-0000-7000-8000-0000000000b1", name: "복기", revision: 1 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await trigger(page).focus();
  await page.keyboard.press("Enter");
  await expect(pickedLayoutName(page)).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(layoutCard(page, "복기")).toHaveAttribute("data-picked", "");
  await expect(pickedLayoutName(page)).toBeFocused();
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 기본");
  await page.keyboard.press("Enter");
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 복기");
  await expect(trigger(page)).toBeFocused();
  await page.keyboard.press("Space");
  await expect(pickedLayoutName(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(menu(page)).toBeHidden();
  await expect(trigger(page)).toBeFocused();
});

const SECOND_LAYOUT = "01900000-0000-7000-8000-0000000000b1";

test("레이아웃은 저장한 차례로 늘어서고 지금 레이아웃이 표시된다", async ({ page, scenario }) => {
  scenario.documents.saveLayout({ ...scenario.documents.layout(), id: SECOND_LAYOUT, name: "복기", revision: 1 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openOverview(page);
  await expectLayoutOrder(page, ["기본", "복기"]);
  await expect(layoutCard(page, "기본")).toHaveAttribute("aria-current", "true");
  await choose(page, "복기");
  await openOverview(page);
  await expect(layoutCard(page, "복기")).toHaveAttribute("aria-current", "true");
});

test("레이아웃 목록을 읽지 못해도 펼쳐 보기는 열려 있고 초점이 차트 단추로 돌아온다", async ({ page, scenario }) => {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const reading = scenario.hold("/api/layouts");
  await trigger(page).focus();
  await page.keyboard.press("Enter");
  await reading.received;
  await expect(pickedLayoutName(page)).toBeFocused();
  reading.reply({ status: 503, body: { error: { code: "internal", message: "목록 연결 끊김" } } });
  await expect(page.getByRole("status").filter({ hasText: "목록 연결 끊김" })).toBeVisible();
  await expect(menu(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger(page)).toBeFocused();
});

for (const outcome of ["취소", "거절", "성공"] as const) {
  test(`지우기 확인을 키보드로 마친 뒤 레이아웃 버튼에 초점을 돌린다: ${outcome}`, async ({ page, scenario }) => {
    scenario.documents.saveLayout({ ...scenario.documents.layout(), id: "01900000-0000-7000-8000-0000000000b1", name: "복기", revision: 1 });
    if (outcome === "거절") scenario.documents.saveDrawing({ id: "01900000-0000-7000-8000-0000000000d1", symbol: "005930", tool: "hline", points: [{ t: 1, price: 70_000 }], style: {}, text: null, locked: false, hidden: false, periods: null, z: 1, group: null, scope: { kind: "layout", layoutId: DEFAULT_LAYOUT_ID }, revision: 3 });
    await page.goto("/chart");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await trigger(page).focus();
    await page.keyboard.press("Enter");
    await expect(pickedLayoutName(page)).toBeFocused();
    await menu(page).getByRole("button", { name: "지우기", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alertdialog").getByRole("button", { name: "취소", exact: true })).toBeFocused();
    if (outcome === "취소") await page.keyboard.press("Escape");
    else {
      await page.keyboard.press("Tab");
      await page.keyboard.press("Enter");
    }
    await expect(page.getByRole("alertdialog")).toBeHidden();
    if (outcome === "거절") await expect(page.getByRole("status").filter({ hasText: "드로잉이 있어 지울 수 없습니다" })).toBeVisible();
    await expect(trigger(page)).toHaveAccessibleName(`레이아웃: ${outcome === "성공" ? "복기" : "기본"}`);
    await expect(trigger(page)).toBeFocused();
    expect(scenario.documents.layoutSummaries()).toHaveLength(outcome === "성공" ? 1 : 2);
  });
}

test("열지 않은 레이아웃의 이름 바꾸기·사본 만들기·지우기는 지금 화면과 초안을 그대로 둔다", async ({ page, scenario }) => {
  scenario.documents.saveLayout({ ...scenario.documents.layout(), id: SECOND_LAYOUT, name: "복기", revision: 1 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await addWindow(page, /^체결/);
  await expect(trigger(page)).toHaveAttribute("data-layout-dirty", "true");
  await openOverview(page);
  const submit = async (kind: string, name: string) => {
    await menu(page).getByRole("button", { name: kind, exact: true }).click();
    await menu(page).getByRole("textbox", { name: "레이아웃 이름" }).fill(name);
    await page.keyboard.press("Enter");
  };
  await layoutCard(page, "복기").hover();
  await submit("이름 바꾸기", "단타");
  await expectLayoutOrder(page, ["기본", "단타"]);
  await submit("사본 만들기", "단타 2");
  await expectLayoutOrder(page, ["기본", "단타", "단타 2"]);
  await layoutCard(page, "단타").hover();
  await menu(page).getByRole("button", { name: "지우기", exact: true }).click();
  await page.getByRole("button", { name: "레이아웃 지우기", exact: true }).click();
  await expectLayoutOrder(page, ["기본", "단타 2"]);
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 기본");
  await expect(trigger(page)).toHaveAttribute("data-layout-dirty", "true");
  await expect(canvasWindow(page, "trades")).toBeVisible();
  expect(layoutPuts(scenario, DEFAULT_LAYOUT_ID)).toHaveLength(0);
});

test("이름 입력을 키보드로 저장·취소하고 서버가 거절해도 초점을 유지한다", async ({ page, scenario }) => {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const open = async (kind: "다른 이름으로 저장" | "이름 바꾸기") => {
    await expect(trigger(page)).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(pickedLayoutName(page)).toBeFocused();
    await expect(menu(page).getByRole("button", { name: kind, exact: true })).toBeEnabled();
    await menu(page).getByRole("button", { name: kind, exact: true }).focus();
    await page.keyboard.press("Enter");
    const popover = menu(page);
    await expect(popover.getByRole("textbox", { name: "레이아웃 이름" })).toBeFocused();
    return popover;
  };
  await trigger(page).focus();
  const renamed = await open("이름 바꾸기");
  await renamed.getByRole("textbox", { name: "레이아웃 이름" }).fill("키보드1");
  await page.keyboard.press("Enter");
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 키보드1");
  await expect(pickedLayoutName(page)).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(renamed).toBeHidden();
  await expect(trigger(page)).toBeFocused();
  await expectSaved(page);
  for (const kind of ["이름 바꾸기", "다른 이름으로 저장"] as const) {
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

test("다른 이름으로 저장으로 화면을 바꾸는 동안 입력과 거절 사유를 지키고 완료 뒤 버튼에 초점을 돌린다", async ({ page, scenario }) => {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await action(page, "다른 이름으로 저장");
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

for (const roundTrip of [false, true]) {
  test(`이전 레이아웃의 주소 종목 조회는 전환 뒤 적용하지 않는다: ${roundTrip ? "원래 레이아웃으로 돌아옴" : "다른 레이아웃"}`, async ({ page, scenario }) => {
    const id = "01900000-0000-7000-8000-0000000000b1";
    scenario.documents.saveLayout({ ...scenario.documents.layout(), id, name: "복기", revision: 1 });
    const pending = scenario.hold("/api/symbols/005930");
    await page.goto("/chart?symbol=005930&period=W");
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

test("연결 없이 기본 화면으로 열면 펼쳐 보기에서 이름 바꾸기·저장·지우기를 막는다", async ({ page, scenario }) => {
  scenario.reply("/api/ui-state", { status: 503, body: { error: { code: "internal", message: "연결 끊김" } } });
  await page.goto("/chart");
  await expect(page.getByRole("status").filter({ hasText: "서버에 연결하지 못해 기본 화면으로 열었습니다" }).first()).toBeVisible();
  await openOverview(page);
  for (const name of ["이름 바꾸기", "다른 이름으로 저장", "지우기", "다시 저장"]) await expect(menu(page).getByRole("button", { name, exact: true })).toBeDisabled();
});

test("옆 레이아웃의 배치 그림을 한 번 받아 캐시한다", async ({ page, scenario }) => {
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
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  const previewRequests = () => scenario.requests.filter((request) => request.method() === "GET" && new URL(request.url()).pathname === `/api/layouts/${otherId}`);
  const held = scenario.hold((url, request) => request.method() === "GET" && url.pathname === `/api/layouts/${otherId}`);

  await openOverview(page);
  const other = overview(page).locator(`[data-layout-picture="${otherId}"]`);
  await held.received;
  await expect(other.locator(".wp")).toHaveCount(0);
  held.reply({ body: scenario.documents.layout(otherId) });
  await expect(other.locator('.wp[data-kind="book"]')).toBeAttached();
  await expect(other.locator('.wp[data-kind="whale"]')).toBeAttached();

  await page.keyboard.press("ArrowDown");
  await expect(other).toHaveAttribute("data-shown", "");
  await page.keyboard.press("ArrowUp");
  await closeOverview(page);
  await openOverview(page);
  await expect(other.locator('.wp[data-kind="whale"]')).toBeAttached();
  expect(previewRequests()).toHaveLength(1);
});

test("낮은 화면에서도 이름 입력과 오류 문구가 펼쳐 보기 안에 보인다", async ({ page }) => {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  for (const height of [640, 410]) {
    await page.setViewportSize({ width: 1024, height });
    await nameLayout(page, "이름 바꾸기", " ");
    const problem = menu(page).getByRole("alert");
    await expect(problem).toContainText("1~20자");
    const area = (await menu(page).boundingBox())!;
    const note = (await problem.boundingBox())!;
    expect(note.y).toBeGreaterThanOrEqual(area.y);
    expect(note.y + note.height).toBeLessThanOrEqual(area.y + area.height);
    await page.keyboard.press("Escape");
    await closeOverview(page);
  }
});

test("레이아웃 편집은 자동 저장하지 않고 변경됨을 표시하며 저장 버튼·Ctrl+S·되돌리기로 반영하거나 취소한다", async ({ page, scenario }) => {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await expect(trigger(page)).not.toHaveAttribute("data-layout-dirty");

  await openOverview(page);
  await expect(menu(page).getByRole("button", { name: "저장", exact: true })).toHaveCount(0);
  await expect(menu(page).getByRole("button", { name: "되돌리기", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await page.keyboard.press("Control+s");
  await expect(page.getByRole("status").filter({ hasText: "바뀐 것이 없습니다" })).toBeVisible();
  expect(layoutPuts(scenario, DEFAULT_LAYOUT_ID)).toHaveLength(0);

  await addWindow(page, /^체결/);
  await expect(canvasWindow(page, "trades")).toBeVisible();
  await expect(trigger(page)).toHaveAttribute("data-layout-dirty", "true");
  await page.clock.fastForward(10_000);
  expect(layoutPuts(scenario, DEFAULT_LAYOUT_ID)).toHaveLength(0);

  await trigger(page).click();
  const savedByButton = page.waitForResponse((r) => r.request().method() === "PUT" && new URL(r.url()).pathname === `/api/layouts/${DEFAULT_LAYOUT_ID}` && r.ok());
  await menu(page).getByRole("button", { name: "저장", exact: true }).click();
  await savedByButton;
  await expect(menu(page).getByRole("button", { name: "저장", exact: true })).toHaveCount(0);
  await expect(trigger(page)).not.toHaveAttribute("data-layout-dirty");
  expect(layoutPuts(scenario, DEFAULT_LAYOUT_ID)).toHaveLength(1);
  expect(scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.some((w) => w.kind === "trades")).toBe(true);
  await page.keyboard.press("Escape");

  await addWindow(page, /^프로그램/);
  await expect(canvasWindow(page, "program")).toBeVisible();
  await expect(trigger(page)).toHaveAttribute("data-layout-dirty", "true");

  await trigger(page).click();
  await menu(page).getByRole("button", { name: "되돌리기", exact: true }).click();
  await expect(canvasWindow(page, "program")).toHaveCount(0);
  await expect(canvasWindow(page, "trades")).toBeVisible();
  await expect(trigger(page)).not.toHaveAttribute("data-layout-dirty");
  expect(layoutPuts(scenario, DEFAULT_LAYOUT_ID)).toHaveLength(1);
  await page.keyboard.press("Escape");

  await addWindow(page, /^프로그램/);
  await expect(canvasWindow(page, "program")).toBeVisible();
  await saveLayoutByKey(page);
  await expect(trigger(page)).not.toHaveAttribute("data-layout-dirty");
  expect(layoutPuts(scenario, DEFAULT_LAYOUT_ID)).toHaveLength(2);
  expect(scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.some((w) => w.kind === "program")).toBe(true);
});

test("종목·봉 주기만 바꾸면 변경됨이 꺼진 채 브라우저 초안으로 새로고침 뒤 복원되고 다음 저장 때 함께 남는다", async ({ page, scenario }) => {
  scenario.reply((url) => url.pathname === "/api/symbols/005930/trades", { body: { symbol: "005930", venue: "combined", trades: [], skippedRows: 0 } });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await symbol(page, "005930");
  await pickChartPeriod(page, "주");
  await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 통합 주");
  await expect(trigger(page)).not.toHaveAttribute("data-layout-dirty");
  await page.clock.fastForward(10_000);
  expect(layoutPuts(scenario, DEFAULT_LAYOUT_ID)).toHaveLength(0);

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-label", "칸 1: 삼성전자 통합 주");
  await expect(trigger(page)).not.toHaveAttribute("data-layout-dirty");
  expect(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID))).toMatchObject({ symbol: "IDX:001", period: "D" });

  await addWindow(page, /^체결/);
  await expect(trigger(page)).toHaveAttribute("data-layout-dirty", "true");
  await saveLayoutByKey(page);
  expect(firstChart(scenario.documents.layout(DEFAULT_LAYOUT_ID))).toMatchObject({ symbol: "005930", period: "W" });
});

test("저장하지 않은 변경은 새로고침 뒤에도 초안과 변경됨 상태로 유지된다", async ({ page, scenario }) => {
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await addWindow(page, /^체결/);
  await expect(canvasWindow(page, "trades")).toBeVisible();
  await expect(trigger(page)).toHaveAttribute("data-layout-dirty", "true");

  await page.reload();
  await expect(canvasWindow(page, "trades")).toBeVisible();
  await expect(trigger(page)).toHaveAttribute("data-layout-dirty", "true");
  expect(layoutPuts(scenario, DEFAULT_LAYOUT_ID)).toHaveLength(0);
});

test("변경이 있을 때 다른 레이아웃으로 바꾸면 취소·저장 안 하고 바꾸기·저장하고 바꾸기 세 갈래가 동작한다", async ({ page, scenario }) => {
  const secondId = "01900000-0000-7000-8000-0000000000b1";
  scenario.documents.saveLayout({ ...scenario.documents.layout(), id: secondId, name: "복기", revision: 1 });
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");

  await addWindow(page, /^체결/);
  await expect(canvasWindow(page, "trades")).toBeVisible();

  await openLayoutCard(page, "복기");
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "취소", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 기본");
  await expect(canvasWindow(page, "trades")).toBeVisible();
  await expect(trigger(page)).toHaveAttribute("data-layout-dirty", "true");

  await openLayoutCard(page, "복기");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "저장 안 하고 바꾸기", exact: true }).click();
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 복기");
  expect(layoutPuts(scenario, DEFAULT_LAYOUT_ID)).toHaveLength(0);
  await choose(page, "기본");
  await expect(canvasWindow(page, "trades")).toHaveCount(0);
  await expect(trigger(page)).not.toHaveAttribute("data-layout-dirty");

  await addWindow(page, /^체결/);
  await expect(canvasWindow(page, "trades")).toBeVisible();
  await openLayoutCard(page, "복기");
  await expect(dialog).toBeVisible();
  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && new URL(r.url()).pathname === `/api/layouts/${DEFAULT_LAYOUT_ID}` && r.ok());
  await dialog.getByRole("button", { name: "저장하고 바꾸기", exact: true }).click();
  await saved;
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 복기");
  expect(scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.some((w) => w.kind === "trades")).toBe(true);
});

test("이름 바꾸기·새 레이아웃·지우기는 현재 초안을 서버에 저장하지 않고 바로 반영한다", async ({ page, scenario }) => {
  serveEmptyTrades(scenario);
  serveEmptyProgramTrades(scenario);
  await page.goto("/chart");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await addWindow(page, /^체결/);
  await expect(canvasWindow(page, "trades")).toBeVisible();
  await expect(trigger(page)).toHaveAttribute("data-layout-dirty", "true");

  await nameLayout(page, "이름 바꾸기", "메인");
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 메인");
  await expect(pickedLayoutName(page)).toBeFocused();
  await closeOverview(page);
  await expect(trigger(page)).toHaveAttribute("data-layout-dirty", "true");
  await expect(canvasWindow(page, "trades")).toBeVisible();
  expect(scenario.documents.layout(DEFAULT_LAYOUT_ID).name).toBe("메인");
  expect(scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.some((w) => w.kind === "trades")).toBe(false);

  await createLayout(page);
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 기본");
  expect(scenario.documents.layout(DEFAULT_LAYOUT_ID).windows.some((w) => w.kind === "trades")).toBe(false);

  await action(page, "지우기");
  await page.getByRole("button", { name: "레이아웃 지우기", exact: true }).click();
  await expect(trigger(page)).toHaveAccessibleName("레이아웃: 메인");
  await expect(canvasWindow(page, "trades")).toBeVisible();
  await expect(trigger(page)).toHaveAttribute("data-layout-dirty", "true");
});
