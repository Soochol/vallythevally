import { readFile } from "node:fs/promises";
import { cell, DEFAULT_LAYOUT_ID, expect, test } from "./harness";
import type { PublicSession } from "./fixtures/public-mode-data";
import { openSystemSettings } from "./system-menu";

test.use({ clockStart: "20261109100000" });

const SESSION_A: PublicSession = { provider: "google", createdAt: Date.parse("2026-11-09T09:30:00+09:00") / 1000 };
const SESSION_B: PublicSession = { provider: "naver", createdAt: Date.parse("2026-11-09T09:35:00+09:00") / 1000 };
const SETTINGS = { v: 1, style: "candle", scale: "normal", indicators: [], compare: [], panels: [] };
const pathOf = (request: { url(): string }) => new URL(request.url()).pathname;

test("공개 모드에서 계정 A 셋업을 내보내 계정 B로 가져오면 관심종목·레이아웃·그리기가 반영된다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION_A);
  scenario.documents.saveWatchlists({
    revision: 200,
    lists: [{ id: "wl-a", name: "계정A 관심", symbols: ["000660", "005930"], groups: [{ id: "g-a", name: "핵심", symbols: ["000660", "005930"] }] }],
  });
  scenario.documents.saveLayout({
    id: "layout-a",
    name: "계정A 레이아웃",
    sync: { crosshair: false, scroll: false, crosshairScope: "all" },
    windows: [{ id: "cell-a", link: "a", kind: "chart", symbol: "005930", venue: "combined", period: "D", chartSettings: SETTINGS }],
    placement: { v: 1, dock: null, canvas: null },
    revision: 201,
  });
  scenario.documents.saveDrawing({
    id: "draw-a",
    symbol: "005930",
    tool: "hline",
    points: [{ t: 1_794_186_000, price: 70_000 }],
    text: "계정A 지지선",
    style: { color: "#ff6b78", width: 2, dash: "solid", opacity: 1, fill: null },
    locked: false,
    hidden: false,
    periods: null,
    z: 1,
    group: null,
    scope: { kind: "symbol" },
    revision: 202,
  });
  scenario.publicMode.documents.read("drawings", "005930");

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  const dlg = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await dlg.getByRole("tab", { name: "데이터" }).click();

  const downloadPromise = page.waitForEvent("download");
  await dlg.getByRole("button", { name: "셋업 내보내기" }).click();
  const download = await downloadPromise;
  const bundlePath = await download.path();
  expect(bundlePath).not.toBeNull();
  const exportedRaw = await readFile(bundlePath!, "utf8");
  const exportedJson = JSON.parse(exportedRaw) as { version: number; documents: { kind: string; id: string }[] };
  expect(exportedJson.version).toBe(1);
  expect(exportedJson.documents.some((d) => d.kind === "watchlists" && d.id === "main")).toBe(true);
  expect(exportedJson.documents.some((d) => d.kind === "layout" && d.id === "layout-a")).toBe(true);
  expect(exportedJson.documents.some((d) => d.kind === "drawing" && d.id === "draw-a")).toBe(true);

  scenario.publicMode.enable(SESSION_B);
  scenario.publicMode.documents.omit("screens", "main");
  scenario.publicMode.documents.omit("heatmap_themes", "main");
  scenario.publicMode.documents.omit("settings", "main");
  scenario.publicMode.documents.omit("layouts", "layout-a");
  scenario.publicMode.documents.omit("drawings", "005930");
  scenario.documents.deleteLayout("layout-a");
  scenario.documents.deleteDrawing("draw-a");
  await page.evaluate(async () => {
    const current = (await (await fetch("/v1/documents/watchlists/main")).json()) as { version: number };
    await fetch("/v1/documents/watchlists/main", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        readVersion: current.version,
        body: { revision: 1, lists: [{ id: "wl-b", name: "계정B 기존", symbols: ["035420"], groups: [] }] },
      }),
    });
  });

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  const dlgB = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await dlgB.getByRole("tab", { name: "데이터" }).click();

  await dlgB.getByLabel("셋업 묶음 파일 선택").setInputFiles({
    name: "account-a-setup.json",
    mimeType: "application/json",
    buffer: Buffer.from(exportedRaw, "utf8"),
  });

  const preview = dlgB.getByTestId("setup-bundle-preview");
  await expect(preview).toBeVisible();
  const watchlistsRow = preview.locator('[data-bundle-kind="watchlists"]');
  await expect(watchlistsRow).toContainText("겹치는 항목 1건");
  await expect(watchlistsRow.getByRole("radio", { name: "건너뛰기" })).toHaveAttribute("aria-checked", "true");
  await watchlistsRow.getByRole("radio", { name: "덮어쓰기" }).click();

  const layoutsRow = preview.locator('[data-bundle-kind="layouts"]');
  await expect(layoutsRow).toContainText("겹치는 항목 1건");
  await expect(layoutsRow.getByRole("radio", { name: "건너뛰기" })).toHaveAttribute("aria-checked", "true");

  await preview.getByRole("button", { name: "가져오기 실행" }).click();
  const result = dlgB.getByTestId("setup-bundle-result");
  await expect(result).toBeVisible();
  await expect(result.locator('[data-result-kind="watchlists"]')).toContainText("1");
  await expect(result.locator('[data-result-kind="drawings"]')).toContainText("1");

  const verifyDownloadPromise = page.waitForEvent("download");
  await result.getByRole("button", { name: "대조 JSON 내려받기" }).click();
  const verifyDownload = await verifyDownloadPromise;
  const verifyPath = await verifyDownload.path();
  const verifyJson = JSON.parse(await readFile(verifyPath!, "utf8")) as { version: number; documents: { kind: string; id: string; sha256: string }[] };
  expect(verifyJson.version).toBe(1);
  expect(verifyJson.documents.some((d) => d.kind === "drawings" && d.id === "draw-a" && /^[0-9a-f]{64}$/.test(d.sha256))).toBe(true);

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  const watchlistCodes = await page
    .getByRole("complementary", { name: "관심종목" })
    .locator("li[data-code]")
    .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-code")));
  expect(watchlistCodes).toEqual(["000660", "005930"]);

  const layoutIds = scenario.publicMode.documents.ids("layouts");
  expect(layoutIds).toContain(DEFAULT_LAYOUT_ID);
  expect(layoutIds).toContain("layout-a");
  expect(scenario.publicMode.documents.body("drawings", "005930")).toMatchObject({
    items: { "draw-a": { id: "draw-a", text: "계정A 지지선" } },
  });
});

test("겹침 기본은 건너뛰기이며 모으기 규칙만 든 묶음은 안내만 보이고 쓰기 요청이 없다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION_B);
  scenario.documents.saveWatchlists({
    revision: 50,
    lists: [{ id: "wl-keep", name: "유지 목록", symbols: ["035420"], groups: [] }],
  });

  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  const dlg = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await dlg.getByRole("tab", { name: "데이터" }).click();

  const desktopOnlyBundle = {
    version: 1,
    documents: [
      { kind: "accumulate_rules", id: "acc-1", revision: 1, deleted: false, body: { name: "매월 적립" } },
    ],
  };

  const putsBefore = scenario.requests.filter((r) => r.method() === "PUT" && pathOf(r).startsWith("/v1/documents/")).length;
  await dlg.getByLabel("셋업 묶음 파일 선택").setInputFiles({
    name: "accumulate-only.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(desktopOnlyBundle), "utf8"),
  });

  const preview = dlg.getByTestId("setup-bundle-preview");
  await expect(preview.getByTestId("setup-bundle-desktop-only")).toContainText("이 화면에서는 가져오지 않습니다. 데스크톱 앱에서 가져오세요");
  await expect(preview.getByRole("button", { name: "가져오기 실행" })).toBeDisabled();
  expect(scenario.requests.filter((r) => r.method() === "PUT" && pathOf(r).startsWith("/v1/documents/"))).toHaveLength(putsBefore);

  await preview.getByRole("button", { name: "취소" }).click();

  const overlapBundle = {
    version: 1,
    documents: [
      { kind: "watchlists", id: "main", revision: 99, deleted: false, body: { lists: [{ id: "wl-new", name: "새 목록", symbols: ["005930"], groups: [] }] } },
    ],
  };
  const wlPutsBefore = scenario.requests.filter((r) => r.method() === "PUT" && pathOf(r) === "/v1/documents/watchlists/main").length;
  await dlg.getByLabel("셋업 묶음 파일 선택").setInputFiles({
    name: "overlap-watchlist.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(overlapBundle), "utf8"),
  });

  const preview2 = dlg.getByTestId("setup-bundle-preview");
  const wlRow = preview2.locator('[data-bundle-kind="watchlists"]');
  await expect(wlRow.getByRole("radio", { name: "건너뛰기" })).toHaveAttribute("aria-checked", "true");
  await preview2.getByRole("button", { name: "가져오기 실행" }).click();

  const result = dlg.getByTestId("setup-bundle-result");
  await expect(result.locator('[data-result-kind="watchlists"]')).toContainText("1");
  expect(scenario.requests.filter((r) => r.method() === "PUT" && pathOf(r) === "/v1/documents/watchlists/main")).toHaveLength(wlPutsBefore);
  expect((scenario.publicMode.documents.body("watchlists", "main") as { lists: { id: string }[] }).lists[0]?.id).toBe("wl-keep");
});

test("진입 맥락 묶음 가져오기 시 금지 시세 칸을 제외하고 안내 문구를 보이며 journal 문서에 저장한다", async ({ page, scenario }) => {
  scenario.publicMode.enable(SESSION_B);
  await page.goto("/");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  const dlg = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  await dlg.getByRole("tab", { name: "데이터" }).click();

  const journalBundle = {
    version: 1,
    documents: [{
      kind: "journal",
      id: "2026-11",
      revision: 2,
      deleted: false,
      body: {
        entries: [{
          accountRef: "acc_opaque_b",
          day: "2026-11-09",
          orderNo: "ord-77",
          code: "005930",
          memo: "시세 제거 확인",
          tags: ["복기"],
          price: 71_000,
          daily: { state: "measured" },
        }],
      },
    }],
  };

  await dlg.getByLabel("셋업 묶음 파일 선택").setInputFiles({
    name: "journal-context.json",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(journalBundle), "utf8"),
  });

  const preview = dlg.getByTestId("setup-bundle-preview");
  await expect(preview.getByTestId("setup-bundle-journal-recompute")).toContainText("시세 값은 다시 계산됩니다");
  await preview.getByRole("button", { name: "가져오기 실행" }).click();
  await expect(dlg.getByTestId("setup-bundle-result").locator('[data-result-kind="journal"]')).toContainText("1");

  expect(scenario.publicMode.documents.body("journal", "2026-11")).toEqual({
    revision: 2,
    entries: [{
      accountRef: "acc_opaque_b",
      day: "2026-11-09",
      orderNo: "ord-77",
      code: "005930",
      memo: "시세 제거 확인",
      tags: ["복기"],
    }],
  });
});
