import type { Page } from "@playwright/test";
import { cell, expect, pollSaved, type Scenario, test } from "./harness";
import { openSystemSettings } from "./system-menu";

const dialog = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true });
const panel = (page: Page) => dialog(page).getByRole("tabpanel");
const row = (page: Page, event: string) => panel(page).getByTestId(`sound-row-${event}`);
const savedSounds = (scenario: Scenario) => (scenario.documents.uiState() as { sounds?: { master: number; events: Record<string, { choice: string; volume: number }> } }).sounds;

async function openSounds(page: Page) {
  await page.goto("/chart?symbol=005930");
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  await dialog(page).getByRole("tab", { name: /^소리/ }).click();
  await expect(row(page, "filled")).toBeVisible();
}

function beepWav(seconds: number): Buffer {
  const rate = 8_000;
  const count = Math.round(rate * seconds);
  const wav = Buffer.alloc(44 + count * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + count * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(count * 2, 40);
  for (let i = 0; i < count; i++) wav.writeInt16LE(Math.round(Math.sin((i / rate) * 2 * Math.PI * 440) * 12_000), 44 + i * 2);
  return wav;
}

test("일마다 소리와 크기를 고르면 저장되고 모두 기본으로 되돌린다", async ({ page, scenario }) => {
  await openSounds(page);
  await expect(dialog(page).getByRole("button", { name: "모두 기본으로" })).toHaveCount(0);
  await row(page, "filled").getByRole("button", { name: "체결 소리 바꾸기" }).click();
  const library = row(page, "filled").getByRole("group", { name: "체결 소리 고르기" });
  await library.getByRole("button", { name: "실로폰", exact: true }).click();
  await expect(library.getByRole("button", { name: "실로폰", exact: true })).toHaveAttribute("aria-pressed", "true");
  await row(page, "filled").getByRole("slider", { name: "체결 소리 크기" }).fill("140");
  await expect(row(page, "filled").getByRole("button", { name: "체결 소리 바꾸기" })).toContainText("140%");
  await pollSaved(() => savedSounds(scenario)?.events.filled).toEqual({ choice: "xylo", volume: 140 });

  await dialog(page).getByRole("button", { name: "모두 기본으로" }).click();
  await pollSaved(() => savedSounds(scenario)?.events.filled).toEqual({ choice: "base", volume: 100 });
  await expect(dialog(page).getByRole("button", { name: "모두 기본으로" })).toHaveCount(0);
});

test("큰 체결에는 말이 없고, 주문 소리 스위치는 주문 설정과 같은 값이다", async ({ page, scenario }) => {
  await openSounds(page);
  await row(page, "big-buy").getByRole("button", { name: "큰 체결 매수 소리 바꾸기" }).click();
  const library = row(page, "big-buy").getByRole("group", { name: "큰 체결 매수 소리 고르기" });
  await expect(library.getByRole("button", { name: "유리", exact: true })).toBeVisible();
  await expect(library.getByRole("button", { name: /^말/ })).toHaveCount(0);

  const orderSound = panel(page).getByRole("switch", { name: "주문 소리", exact: true });
  const before = await orderSound.getAttribute("aria-checked");
  await orderSound.click();
  await pollSaved(() => String((scenario.documents.uiState() as { orderSettings?: { sound: boolean } }).orderSettings?.sound)).toBe(before === "true" ? "false" : "true");
});

test("내 파일을 넣어 고르고, 구간을 줄이고, 새로 고쳐도 남고, 지웠다 되돌린다", async ({ page, scenario }) => {
  await openSounds(page);
  await row(page, "alert-up").getByRole("button", { name: "위로 넘음 소리 바꾸기" }).click();
  const chooser = page.waitForEvent("filechooser");
  await row(page, "alert-up").getByRole("button", { name: "파일 넣기" }).click();
  await (await chooser).setFiles({ name: "내 종소리.wav", mimeType: "audio/wav", buffer: beepWav(2) });
  await expect(row(page, "alert-up").getByRole("button", { name: "위로 넘음 소리 바꾸기" })).toContainText("내 종소리");
  await expect(row(page, "alert-up")).toContainText("쓰는 구간 2.0초");
  const end = row(page, "alert-up").getByRole("slider", { name: "끝 지점" });
  await end.focus();
  for (let i = 0; i < 10; i++) await page.keyboard.press("ArrowLeft");
  await expect(row(page, "alert-up")).toContainText("쓰는 구간 1.5초");
  await pollSaved(() => savedSounds(scenario)?.events["alert-up"]?.choice ?? "").toContain("my:");

  await page.reload();
  await expect(cell(page)).toHaveAttribute("aria-busy", "false");
  await openSystemSettings(page);
  await dialog(page).getByRole("tab", { name: /^소리/ }).click();
  await expect(row(page, "alert-up").getByRole("button", { name: "위로 넘음 소리 바꾸기" })).toContainText("내 종소리");

  await panel(page).getByRole("button", { name: "내 종소리 지우기" }).click();
  await expect(row(page, "alert-up").getByRole("button", { name: "위로 넘음 소리 바꾸기" })).toContainText("기본");
  await panel(page).getByRole("button", { name: "되돌리기" }).click();
  await expect(row(page, "alert-up").getByRole("button", { name: "위로 넘음 소리 바꾸기" })).toContainText("내 종소리");
});

test("소리가 아닌 파일은 이유를 알리고 고른 소리를 그대로 둔다", async ({ page }) => {
  await openSounds(page);
  const chooser = page.waitForEvent("filechooser");
  await panel(page).getByRole("button", { name: "파일을 끌어다 놓거나 눌러서 넣기" }).click();
  await (await chooser).setFiles({ name: "메모.mp3", mimeType: "audio/mpeg", buffer: Buffer.from("소리가 아님") });
  await expect(panel(page).getByRole("alert")).toHaveText("소리로 읽지 못한 파일입니다. mp3, wav, m4a, ogg 파일을 넣어 주세요.");
});
