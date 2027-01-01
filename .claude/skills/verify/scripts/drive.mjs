#!/usr/bin/env node
import { createRequire } from "node:module";
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const { chromium, expect } = createRequire(join(root, "web/package.json"))("@playwright/test");
const [baseURL, evidence, journey] = process.argv.slice(2);
if (!baseURL || !evidence || !journey) throw new Error("usage: drive.mjs <base-url> <evidence-dir> <journey>");
mkdirSync(evidence, { recursive: true });

let tag = journey;
const taken = (t) => readdirSync(evidence).some((f) => f.startsWith(`${t}.`) || f.startsWith(`${t}-0`) || f === `${t}-failure.png`);
for (let n = 2; taken(tag); n++) tag = `${journey}-${n}`;
const shot = (name) => join(evidence, `${tag}-${name}`);
const SEARCH_BUTTON_TITLE = /^종목 검색( \(.+\))?$/;
const SECRET_QUERY_KEYS = ["code", "state", "code_challenge", "nonce", "token"];
const redacted = (u) => {
  const query = new URLSearchParams(u.search);
  for (const key of SECRET_QUERY_KEYS) if (query.has(key)) query.set(key, "…");
  const text = query.toString();
  return u.pathname + (text ? `?${text}` : "");
};
const currentLayout = async (page) => {
  const prefs = await (await page.request.get("/api/ui-state")).json();
  return (await page.request.get(`/api/layouts/${prefs.lastLayoutId}`)).json();
};
const customIndicators = async (page) => {
  const body = await (await page.request.get("/api/setup/custom-indicators")).json();
  return Array.isArray(body) ? body : Object.values(body).find(Array.isArray) ?? [];
};
const saveLayoutByKey = async (page) => {
  const saved = page.waitForResponse((r) => r.request().method() === "PUT" && new URL(r.url()).pathname.startsWith("/api/layouts/") && r.ok());
  await page.keyboard.press("Control+s");
  await saved;
};
const journeys = {
  async "search-chart"(page, log) {
    await page.goto("/chart");
    const cell = page.getByRole("region", { name: /^칸 1: / });
    await cell.waitFor();
    await expect(cell).toHaveAttribute("aria-busy", "false");
    log("opened", await cell.getAttribute("aria-label"));
    await expect(cell).toHaveAttribute("aria-label", /^칸 1: 코스피 /);
    await page.getByTitle(SEARCH_BUTTON_TITLE).click();
    const dialog = page.getByRole("dialog", { name: "종목 검색" });
    await dialog.getByRole("combobox", { name: "종목 검색" }).fill("삼성전자");
    const option = dialog.getByRole("option").filter({ hasText: "005930" }).first();
    await option.waitFor();
    await page.screenshot({ path: shot("01-search-results.png") });
    await option.click();
    await expect(cell).toHaveAttribute("aria-label", /삼성전자/);
    await expect(cell).toHaveAttribute("aria-busy", "false");
    const chart = cell.locator("[data-bar-count]");
    await expect(chart).not.toHaveAttribute("data-bar-count", "0");
    const bars = Number(await chart.getAttribute("data-bar-count"));
    log("chart", { label: await cell.getAttribute("aria-label"), bars, firstBarT: await chart.getAttribute("data-first-bar-t") });
    await page.screenshot({ path: shot("02-chart-after-search.png") });
    if (!(bars > 0)) throw new Error("no bars rendered");
    const uiState = await (await page.request.get("/api/ui-state")).json();
    log("server ui-state after search", uiState);
    return { label: await cell.getAttribute("aria-label"), bars };
  },
  async "watchlist-add"(page, log) {
    await page.goto("/chart");
    const panel = page.getByRole("complementary", { name: "관심종목" });
    const head = page.getByRole("group", { name: /^관심종목( \d+)? 창 머리$/ });
    await expect(head.getByRole("button", { name: "목록 1", exact: true })).toBeVisible();
    await expect(panel.locator("li[data-code]")).toHaveCount(0);
    await page.screenshot({ path: shot("01-watchlist-empty.png") });
    await head.getByRole("button", { name: "관심종목에 넣기" }).click();
    const dialog = page.getByRole("dialog", { name: "관심종목에 넣을 종목 검색" });
    await dialog.getByRole("combobox", { name: "종목 검색" }).fill("삼성전자");
    await dialog.getByRole("option").filter({ hasText: "005930" }).first().click();
    await expect(panel.locator('li[data-code="005930"]')).toBeVisible();
    await page.screenshot({ path: shot("02-watchlist-added.png") });
    await expect.poll(async () => JSON.stringify(await (await page.request.get("/api/watchlists")).json())).toContain("005930");
    await page.reload();
    await expect(page.getByRole("complementary", { name: "관심종목" }).locator('li[data-code="005930"]')).toBeVisible();
    const stored = await (await page.request.get("/api/watchlists")).json();
    log("server watchlists after reload", stored);
    await page.screenshot({ path: shot("03-watchlist-after-reload.png") });
    return { codes: ["005930"] };
  },
  async "indicator-add"(page, log) {
    await page.goto("/chart");
    const cell = page.getByRole("region", { name: /^칸 1: / });
    await expect(cell).toHaveAttribute("aria-busy", "false");
    const rsiRow = cell.locator("[data-indicator-row]").filter({ hasText: "RSI 14" });
    await expect(rsiRow).toHaveCount(0);
    await page.keyboard.press("i");
    const dialog = page.getByRole("dialog", { name: "지표와 차트 설정", exact: true });
    await dialog.getByRole("combobox", { name: "지표·비교 찾기" }).fill("RSI");
    const option = dialog.getByRole("option", { name: "RSI", exact: true });
    await option.click();
    await expect(option).toHaveAccessibleDescription("차트에 있음");
    await page.screenshot({ path: shot("01-indicator-picked.png") });
    await dialog.getByRole("combobox", { name: "지표·비교 찾기" }).press("Escape");
    await expect(dialog).toBeHidden();
    await expect(rsiRow).toBeVisible();
    await saveLayoutByKey(page);
    await page.reload();
    await expect(cell).toHaveAttribute("aria-busy", "false");
    await expect(rsiRow).toBeVisible();
    const stored = await currentLayout(page);
    log("server layout after reload", { id: stored.id, hasRsi: JSON.stringify(stored.windows).includes('"rsi"') });
    if (!JSON.stringify(stored.windows).includes('"rsi"')) throw new Error("server layout has no rsi indicator");
    await page.screenshot({ path: shot("02-indicator-after-reload.png") });
    return { layout: stored.id, legend: await rsiRow.innerText() };
  },
  async "indicator-code"(page, log) {
    await page.goto("/chart");
    const cell = page.getByRole("region", { name: /^칸 1: / });
    await expect(cell).toHaveAttribute("aria-busy", "false");
    const before = await cell.boundingBox();
    await page.keyboard.press("i");
    const finder = page.getByRole("dialog", { name: "지표와 차트 설정", exact: true });
    await finder.getByRole("button", { name: "새로 만들기", exact: true }).click();
    const about = page.getByRole("textbox", { name: "지표 설명" });
    await page.getByRole("button", { name: "20일 평균선 그리기 넣기", exact: true }).click();
    await about.fill("검증용 설명");
    await expect.poll(async () => (await customIndicators(page)).map((entry) => entry.description)).toEqual(["검증용 설명"]);
    const [stored] = await customIndicators(page);
    if (!stored.source.includes("plot")) throw new Error("recipe code was not stored");
    log("stored custom indicator", stored);
    const staged = await cell.boundingBox();
    if (staged.x + staged.width > page.viewportSize().width / 2) throw new Error("chart is not in the left half");
    await page.screenshot({ path: shot("01-code-panel.png") });
    await page.reload();
    await expect(cell).toHaveAttribute("aria-busy", "false");
    await expect.poll(() => cell.boundingBox()).toEqual(before);
    await page.keyboard.press("i");
    await finder.getByRole("combobox", { name: "지표·비교 찾기" }).fill("검증용");
    await expect(finder.getByRole("option", { name: stored.name, exact: true })).toContainText("검증용 설명");
    await page.screenshot({ path: shot("02-found-by-description.png") });
    return { name: stored.name, description: stored.description };
  },
  async "layout-save-as"(page, log) {
    await page.goto("/chart");
    const cells = (n) => page.getByRole("region", { name: new RegExp(`^칸 ${n}: `) });
    await expect(cells(1)).toHaveAttribute("aria-busy", "false");
    await expect(cells(2)).toHaveCount(0);
    const trigger = page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^레이아웃:/ });
    const overview = page.getByRole("dialog", { name: "작업 화면 펼쳐 보기" });
    const original = await currentLayout(page);
    await page.getByTitle(SEARCH_BUTTON_TITLE).click();
    const search = page.getByRole("dialog", { name: "종목 검색", exact: true });
    await search.getByRole("group", { name: "시장 필터" }).getByRole("button", { name: "창", exact: true }).click();
    await search.getByRole("option", { name: /^차트 창 더하기/ }).click();
    await expect(search).toBeHidden();
    await trigger.click();
    await expect(trigger).toHaveAttribute("data-layout-dirty", "true");
    await page.screenshot({ path: shot("01-window-added.png") });
    await overview.getByRole("button", { name: "다른 이름으로 저장", exact: true }).click();
    await overview.getByRole("textbox", { name: "레이아웃 이름" }).fill("복기");
    await overview.getByRole("button", { name: "저장", exact: true }).click();
    await expect(overview).toBeHidden();
    await expect(cells(2)).toBeVisible();
    await expect(trigger).toHaveAccessibleName("레이아웃: 복기");
    await expect.poll(async () => (await currentLayout(page)).name).toBe("복기");
    await page.reload();
    await expect(trigger).toHaveAccessibleName("레이아웃: 복기");
    await expect(cells(2)).toBeVisible();
    const charts = (layout) => layout.windows.filter((w) => w.kind === "chart").length;
    const copy = await currentLayout(page);
    const kept = await (await page.request.get(`/api/layouts/${original.id}`)).json();
    log("server layouts after reload", { copy: [copy.id, charts(copy)], original: [kept.id, charts(kept)] });
    if (copy.id === original.id || charts(copy) !== 2 || charts(kept) !== 1) throw new Error("saved copy and original do not hold 2 and 1 charts");
    await page.screenshot({ path: shot("02-copy-after-reload.png") });
    return { copy: copy.id, original: kept.id };
  },
};
journeys["layout-save-load"] = async (page, log) => {
  await page.goto("/chart");
  await expect(page.getByRole("region", { name: /^칸 1: / })).toHaveAttribute("aria-busy", "false");
  const trigger = page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^레이아웃:/ });
  const overview = page.getByRole("dialog", { name: "작업 화면 펼쳐 보기" });
  const kinds = async () => (await currentLayout(page)).windows.map((w) => w.kind);
  const before = await kinds();
  if (before.includes("trades")) throw new Error("trades window already saved");
  await page.getByTitle(SEARCH_BUTTON_TITLE).click();
  const search = page.getByRole("dialog", { name: "종목 검색", exact: true });
  await search.getByRole("group", { name: "시장 필터" }).getByRole("button", { name: "창", exact: true }).click();
  await search.getByRole("option", { name: /^체결 창 더하기/ }).click();
  await expect(trigger).toHaveAttribute("data-layout-dirty", "true");
  await trigger.click();
  await overview.getByRole("button", { name: "서버에 저장", exact: true }).click();
  await expect(overview).toContainText("서버에 저장했습니다");
  await expect.poll(kinds).toContain("trades");
  await page.screenshot({ path: shot("01-saved.png") });
  await overview.getByRole("status").getByRole("button", { name: "취소", exact: true }).click();
  await expect.poll(kinds).toEqual(before);
  await expect(trigger).toHaveAttribute("data-layout-dirty", "true");
  await overview.getByRole("button", { name: "서버에서 불러오기", exact: true }).click();
  await expect(overview).toContainText("서버에서 불러왔습니다");
  await expect(trigger).not.toHaveAttribute("data-layout-dirty", "true");
  await page.screenshot({ path: shot("02-loaded.png") });
  await overview.getByRole("status").getByRole("button", { name: "취소", exact: true }).click();
  await expect(trigger).toHaveAttribute("data-layout-dirty", "true");
  const after = await kinds();
  log("server windows", { before, after });
  return { before, after };
};
if (!journeys[journey]) throw new Error(`unknown journey ${journey}; have ${Object.keys(journeys)}`);

const tmp = join(root, "target/t");
mkdirSync(tmp, { recursive: true });
const browser = await chromium.launch({ env: { ...process.env, TMPDIR: tmp }, chromiumSandbox: true });
const context = await browser.newContext({ baseURL, locale: "ko-KR", timezoneId: "Asia/Seoul", viewport: { width: 1440, height: 900 }, serviceWorkers: "block" });
const page = await context.newPage();
const requests = [];
const hosts = new Set();
const consoleErrors = [];
const steps = [];
page.on("request", (r) => hosts.add(new URL(r.url()).host));
page.on("websocket", (w) => hosts.add(new URL(w.url()).host));
page.on("response", (r) => { const u = new URL(r.url()); requests.push({ status: r.status(), method: r.request().method(), host: u.host, path: redacted(u) }); });
page.on("console", (m) => { if (m.type() === "error") consoleErrors.push(m.text()); });
page.on("pageerror", (e) => consoleErrors.push(String(e)));
const log = (...a) => { steps.push(a); console.log("drive:", ...a.map((x) => (typeof x === "string" ? x : JSON.stringify(x)))); };
let outcome = { journey, ok: false };
try {
  const result = await journeys[journey](page, log);
  outcome = { journey, ok: true, result };
} catch (e) {
  outcome = { journey, ok: false, error: String(e) };
  await page.screenshot({ path: shot("failure.png") }).catch(() => {});
} finally {
  const allowed = new Set([new URL(baseURL).host]);
  const foreignHosts = [...hosts].filter((h) => !allowed.has(h) && h !== "");
  if (outcome.ok && (consoleErrors.length || foreignHosts.length)) outcome = { ...outcome, ok: false, error: `consoleErrors=${consoleErrors.length} foreignHosts=${foreignHosts.join(",")}` };
  writeFileSync(join(evidence, `${tag}.json`), JSON.stringify({ ...outcome, baseURL, steps, requests, foreignHosts, consoleErrors }, null, 1));
  await browser.close();
}
console.log(JSON.stringify(outcome));
process.exit(outcome.ok ? 0 : 1);
