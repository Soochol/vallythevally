import type { Page } from "@playwright/test";
import { marketOverviewBaseline } from "./fixtures/market-data";
import { expect, test } from "./harness";

const main = (page: Page) => page.getByRole("main", { name: "시장 종합", exact: true });
const card = (page: Page, name: string) => main(page).getByRole("region", { name, exact: true });

async function revealCard(page: Page, name: string) {
  const target = card(page, name);
  await target.scrollIntoViewIfNeeded();
  return target;
}

function proWithFutures(scope: "all" | "kospi" | "kosdaq") {
  const base = marketOverviewBaseline(new URL(`http://host/api/market-overview/pro?scope=${scope}`), "GET")!.body as {
    sessionDna: { status: "ok"; value: { windows: Array<Record<string, unknown>> } };
  };
  if (scope === "kosdaq") return base;
  const futuresByWindow: Record<string, { individualDeltaEok: number; foreignDeltaEok: number; institutionDeltaEok: number; sampleCount: number; traded: boolean }> = {
    nxtPre: { individualDeltaEok: -50, foreignDeltaEok: 140, institutionDeltaEok: -90, sampleCount: 15, traded: true },
    krxOpen: { individualDeltaEok: -180, foreignDeltaEok: 420, institutionDeltaEok: -240, sampleCount: 30, traded: true },
    krxMid: { individualDeltaEok: 210, foreignDeltaEok: -640, institutionDeltaEok: 430, sampleCount: 300, traded: true },
    krxClose: { individualDeltaEok: -310, foreignDeltaEok: 880, institutionDeltaEok: -570, sampleCount: 76, traded: true },
    nxtMain: { individualDeltaEok: 0, foreignDeltaEok: 0, institutionDeltaEok: 0, sampleCount: 0, traded: false },
    nxtLate: { individualDeltaEok: 0, foreignDeltaEok: 0, institutionDeltaEok: 0, sampleCount: 0, traded: false },
  };
  return {
    ...base,
    sessionDna: {
      status: "ok",
      value: {
        ...base.sessionDna.value,
        windows: base.sessionDna.value.windows.map((window) => ({
          ...window,
          futures: futuresByWindow[String(window.id)],
        })),
      },
    },
  };
}

test.describe("장중 세션 DNA 지수선물 (DNA-1)", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("전체·코스피 범위에서 구간별 외국인 선물 줄, 시간 부제, 미거래 빗금, 표본 수를 표시한다", async ({ page, scenario }) => {
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/pro" && url.searchParams.get("scope") === "all",
      { body: proWithFutures("all") },
    );

    await page.goto("/market");
    const dna = await revealCard(page, "장중 세션 DNA");
    await expect(dna.locator(".mk-card-basis")).toContainText("+ 코스피200 선물");
    await expect(dna.locator(".mk-dna-fut")).toHaveCount(6);

    const nxtPre = dna.locator('.mk-dna-window[data-window="nxtPre"]');
    await expect(nxtPre.locator(".mk-dna-fut-head")).toContainText("선물 08:45–");
    await expect(nxtPre.locator('.mk-dna-fut li[data-subject="foreign"]')).toHaveCount(1);
    await expect(nxtPre.locator('.mk-dna-fut li[data-subject="foreign"] .mk-dna-val')).toHaveText("+140억");
    await expect(nxtPre.locator(".mk-dna-samples")).toContainText("· 선물 15");

    const krxClose = dna.locator('.mk-dna-window[data-window="krxClose"]');
    await expect(krxClose.locator(".mk-dna-fut-head")).toContainText("선물 ~16:10");
    await expect(krxClose.locator('.mk-dna-fut li[data-subject="foreign"] .mk-dna-val')).toHaveText("+880억");
    await expect(krxClose.locator('.mk-dna-track i[data-futures="true"]')).toHaveCount(1);
    await expect(krxClose.locator(".mk-dna-samples")).toContainText("· 선물 76");

    for (const id of ["nxtMain", "nxtLate"] as const) {
      const win = dna.locator(`.mk-dna-window[data-window="${id}"]`);
      await expect(win.locator(".mk-dna-fut")).toHaveAttribute("data-traded", "false");
      await expect(win.locator(".mk-dna-fut-na")).toHaveText("선물 미거래");
      await expect(win.locator(".mk-dna-samples")).not.toContainText("· 선물");
    }
  });

  test("코스닥 범위에서는 선물 블록을 숨기고 코스피·전체 안내 배지를 보인다", async ({ page, scenario }) => {
    scenario.reply(
      (url) => url.pathname === "/api/market-overview/pro" && url.searchParams.get("scope") === "kosdaq",
      { body: proWithFutures("kosdaq") },
    );

    await page.goto("/market?scope=kosdaq");
    const dna = await revealCard(page, "장중 세션 DNA");
    await expect(dna.locator(".mk-dna-window")).toHaveCount(6);
    await expect(dna.locator(".mk-dna-fut")).toHaveCount(0);
    await expect(dna.locator(".mk-card-basis")).toContainText("지수선물은 코스피·전체 범위에서");
  });

  test("한투 미연결 등 선물 필드가 없는 응답에서는 선물 블록과 선물 표본 표기를 숨긴다", async ({ page }) => {
    await page.goto("/market");
    const dna = await revealCard(page, "장중 세션 DNA");
    await expect(dna.locator(".mk-dna-window")).toHaveCount(6);
    await expect(dna.locator(".mk-dna-fut")).toHaveCount(0);
    await expect(dna.locator(".mk-card-basis")).not.toContainText("+ 코스피200 선물");
    await expect(dna.locator(".mk-dna-samples").first()).not.toContainText("· 선물");
  });
});
