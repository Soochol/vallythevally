import { bookFrame } from "./fixtures/kiwoom-direct/synthetic";
import { CODE, marketLayout, registeredSymbols, seedVaultKeys, sendTo, showDirectMeta, test } from "./fixtures/direct-app";
import { KEY_ONE } from "./fixtures/vault-engine";
import { activateWindow, expect, openChart, reloadChart } from "./harness";
import { openSystemSettings } from "./system-menu";

const kstDigits = (atMs: number): string => new Date(atMs + 9 * 3_600_000).toISOString().replace(/\D/g, "");

test.use({ clockStart: kstDigits(Date.now()).slice(0, 14) });

const bookStampedAgo = (totalAsk: number, agoMs: number): string =>
  bookFrame(CODE, 70_000).replace('"121":"5100"', `"121":"${totalAsk}"`).replace('"21":"093001"', `"21":"${kstDigits(Date.now() - agoMs).slice(8, 14)}"`);

test("증권사 · 계좌의 실시간 시세는 오늘 늦게 온 호가와 다시 연결한 횟수를 보이고 새로고침해도 남는다", async ({ page, context, scenario, kiwoom }) => {
  await showDirectMeta(context);
  marketLayout(scenario, { chart: { symbol: CODE, period: "D" } });
  await seedVaultKeys(page, [KEY_ONE]);
  await page.setViewportSize({ width: 1440, height: 900 });
  await openChart(page, "/chart");
  await activateWindow(page, /^10호가/);
  await expect(page.getByTestId("book-window")).toBeVisible();
  await expect.poll(() => registeredSymbols(kiwoom).has(CODE)).toBe(true);
  const late = page.getByTestId("quote-late-today");
  const reconnects = page.getByTestId("reconnects-today");
  await openSystemSettings(page);
  await expect(late).toHaveText("5초 이상 늦은 적 없음");
  await expect(reconnects).toHaveText("없음");

  for (const totalAsk of [101, 102]) {
    sendTo(kiwoom, KEY_ONE.appKey, bookStampedAgo(totalAsk, 0));
    await expect(page.getByTestId("book-total-ask")).toHaveText(String(totalAsk));
  }
  sendTo(kiwoom, KEY_ONE.appKey, bookStampedAgo(103, 60_000));
  await expect(page.getByTestId("quote-late")).toHaveText(/^호가 \d{2}초 늦음$/);
  kiwoom.liveSockets()[0]!.close();
  await expect(reconnects).toHaveText(/^1번 · 마지막 \d{2}:\d{2}$/);

  await reloadChart(page);
  await openSystemSettings(page);
  await expect(late).toHaveText(/^\d{2}:\d{2} · 최대 \d{2}초 늦음$/);
  await expect(reconnects).toHaveText(/^1번 · 마지막 \d{2}:\d{2}$/);
});
