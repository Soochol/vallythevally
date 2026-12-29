import type { Page } from "@playwright/test";
import { card, chat, colorsIn, editor, layer, openChat, startCapture } from "./chat-capture";
import { CommunityFixture } from "./fixtures/community";
import { expect, type Scenario, test } from "./harness";
import { openPhonePlace, PHONE } from "./phone";
import { CLOCK, openTradingWorkspace } from "./ui-audit-data";

const PNG_DOT = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const frames = (page: Page) => page.locator(".window-frame, .dock-group");
const barButton = (page: Page, name: string) => layer(page).getByRole("button", { name, exact: true });
const send = (page: Page) => chat(page).getByRole("button", { name: "전송", exact: true });

test.use({ clockStart: CLOCK });

async function openWorkspaceChat(page: Page, scenario: Scenario): Promise<CommunityFixture> {
  const community = new CommunityFixture(scenario, { accountId: "acct-me", nickname: "내계정" });
  await openTradingWorkspace(page, scenario);
  await openChat(page);
  return community;
}

async function drag(page: Page, from: readonly [number, number], to: readonly [number, number]): Promise<void> {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move((from[0] + to[0]) / 2, (from[1] + to[1]) / 2);
  await page.mouse.move(...to);
  await page.mouse.up();
}

test("창을 골라 보내면 전송할 때 올라가고 말풍선에 그림과 종목이 보인다", async ({ page, scenario }) => {
  const community = await openWorkspaceChat(page, scenario);
  await startCapture(page);
  await page.keyboard.press("ArrowRight");
  await expect(layer(page).locator(".cap-name")).toBeVisible();
  const name = (await layer(page).locator(".cap-name").innerText()).split("\n")[0]!;
  await page.keyboard.press("Enter");
  await expect(card(page)).toContainText(name);
  await expect(chat(page)).not.toHaveAttribute("data-tucked");
  expect(community.uploadedImages.size).toBe(0);

  await chat(page).getByLabel("채팅 메시지").fill("여기 보세요");
  await send(page).click();
  const mine = chat(page).locator(".ch-m[data-mine='true']").last();
  await expect(mine).toContainText("여기 보세요");
  await expect(card(page)).toHaveCount(0);
  expect(community.uploadedImages.size).toBe(1);
  const shown = (await mine.getByRole("button", { name: "그림 크게 보기" }).boundingBox())!;
  expect(Math.max(shown.width, shown.height)).toBeLessThanOrEqual(241);
  await mine.hover();
  const tools = (await mine.locator(".ch-tools").boundingBox())!;
  expect(tools.x).toBeGreaterThanOrEqual(shown.x);
  expect(tools.x + tools.width).toBeLessThanOrEqual(shown.x + shown.width);
  await mine.getByRole("button", { name: "그림 크게 보기" }).click();
  await expect(page.getByRole("dialog", { name: "첨부 그림 크게 보기" })).toBeVisible();
});

test("창에서 끌면 영역으로 바뀌고 다음에도 영역으로 열리며 Esc는 채팅으로 돌아온다", async ({ page, scenario }) => {
  await openWorkspaceChat(page, scenario);
  await startCapture(page);
  await expect(barButton(page, "창")).toHaveAttribute("aria-pressed", "true");
  const box = (await frames(page).first().boundingBox())!;
  await drag(page, [box.x + 60, box.y + 80], [box.x + 260, box.y + 220]);
  await expect(card(page)).toBeVisible();
  await card(page).getByRole("button", { name: "그림 빼기" }).click();
  await expect(card(page)).toHaveCount(0);

  await startCapture(page);
  await expect(barButton(page, "영역")).toHaveAttribute("aria-pressed", "true");
  await page.mouse.move(box.x + 100, box.y + 100);
  await expect(layer(page).getByText("끌어서 고르세요")).toBeVisible();
  await expect(layer(page).locator(".cap-name")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(layer(page)).toHaveCount(0);
  await expect(chat(page)).toBeVisible();
  await expect(chat(page)).not.toHaveAttribute("data-tucked");
});

for (const mode of ["창", "영역"]) {
  test(`${mode} 고르기에서 우클릭하면 메뉴 없이 채팅으로 돌아온다`, async ({ page, scenario }) => {
    await openWorkspaceChat(page, scenario);
    await startCapture(page);
    await barButton(page, mode).click();
    const box = (await frames(page).first().boundingBox())!;
    await page.mouse.click(box.x + 100, box.y + 100, { button: "right" });
    await expect(layer(page)).toHaveCount(0);
    await expect(page.getByRole("menu")).toHaveCount(0);
    await expect(chat(page)).not.toHaveAttribute("data-tucked");
    await expect(card(page)).toHaveCount(0);
  });
}

test("영역을 끄는 중에 우클릭하면 찍지 않고 채팅으로 돌아온다", async ({ page, scenario }) => {
  await openWorkspaceChat(page, scenario);
  await startCapture(page);
  const box = (await frames(page).first().boundingBox())!;
  await page.mouse.move(box.x + 60, box.y + 80);
  await page.mouse.down();
  await page.mouse.move(box.x + 260, box.y + 220);
  await page.mouse.down({ button: "right" });
  await page.mouse.up({ button: "right" });
  await page.mouse.up();
  await expect(layer(page)).toHaveCount(0);
  await expect(chat(page)).not.toHaveAttribute("data-tucked");
  await expect(card(page)).toHaveCount(0);
});

test("다른 화면은 한 장만 찍고 자르기부터 열며, 취소하면 붙지 않는다", async ({ page, scenario }) => {
  await page.addInitScript(() => {
    const taken = { tracks: [] as MediaStreamTrack[] };
    Object.assign(window, { taken });
    navigator.mediaDevices.getDisplayMedia = async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 800;
      canvas.height = 500;
      const context = canvas.getContext("2d")!;
      const paint = () => {
        context.fillStyle = "#4488cc";
        context.fillRect(0, 0, 800, 500);
        requestAnimationFrame(paint);
      };
      paint();
      const stream = canvas.captureStream(30);
      taken.tracks.push(...stream.getTracks());
      return stream;
    };
  });
  await openWorkspaceChat(page, scenario);
  await startCapture(page);
  await barButton(page, "다른 화면").click();
  await expect(editor(page).getByRole("button", { name: "자르기" })).toHaveAttribute("aria-pressed", "true");
  await expect(editor(page)).toContainText("계좌가 보이면 가리기로 덮으세요");
  expect(await page.evaluate(() => (window as unknown as { taken: { tracks: MediaStreamTrack[] } }).taken.tracks.map((track) => track.readyState))).toEqual(["ended"]);
  await editor(page).getByRole("button", { name: "취소" }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(chat(page)).not.toHaveAttribute("data-tucked");

  await startCapture(page);
  await barButton(page, "다른 화면").click();
  const stage = (await editor(page).getByTestId("picture-stage").boundingBox())!;
  await drag(page, [stage.x + 100, stage.y + 60], [stage.x + 400, stage.y + 210]);
  const cropped = (await editor(page).locator("canvas").boundingBox())!;
  expect(cropped.width / cropped.height).toBeCloseTo(2, 1);
  await editor(page).getByRole("button", { name: "가리기" }).click();
  await drag(page, [cropped.x + 20, cropped.y + 20], [cropped.x + 120, cropped.y + 80]);
  expect(await colorsIn(page, { x: cropped.x + 30, y: cropped.y + 30, width: 60, height: 30 })).toBe(1);
  expect(await colorsIn(page, { x: cropped.x + 5, y: cropped.y + 5, width: 160, height: 90 })).toBeGreaterThan(1);
  await page.keyboard.press("Control+z");
  expect(await colorsIn(page, { x: cropped.x + 5, y: cropped.y + 5, width: 160, height: 90 })).toBe(1);
  await editor(page).getByRole("button", { name: "완료" }).click();
  await expect(card(page)).toContainText("계좌가 보이면 다듬기에서 가리세요");
});

test("그림을 붙여넣거나 끌어다 놓으면 카드로 붙는다", async ({ page, scenario }) => {
  await openWorkspaceChat(page, scenario);
  const carry = (type: "paste" | "drop") =>
    chat(page).getByLabel("채팅 메시지").evaluate((input, { kind, dot }) => {
      const data = new DataTransfer();
      data.items.add(new File([Uint8Array.from(atob(dot), (char) => char.charCodeAt(0))], `${kind}.png`, { type: "image/png" }));
      if (kind === "paste") input.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      else for (const name of ["dragover", "drop"]) input.dispatchEvent(new DragEvent(name, { dataTransfer: data, bubbles: true, cancelable: true }));
    }, { kind: type, dot: PNG_DOT });
  await carry("paste");
  await expect(card(page)).toContainText("paste.png");
  await carry("drop");
  await expect(card(page)).toContainText("drop.png");
  await expect(chat(page).getByText("여기에 놓으세요")).toHaveCount(0);
});

test.describe("휴대폰", () => {
  test.use(PHONE);

  test("사진을 고르면 카드로 붙고 보낸다", async ({ page, scenario }) => {
    const community = new CommunityFixture(scenario, { accountId: "acct-me", nickname: "내계정" });
    await page.goto("/");
    await openPhonePlace(page, "채팅");
    const screen = page.getByTestId("phone-chat-screen");
    await screen.getByLabel("채팅에 넣을 그림").setInputFiles({ name: "사진.png", mimeType: "image/png", buffer: Buffer.from(PNG_DOT, "base64") });
    await expect(card(page)).toContainText("사진.png");
    await screen.getByRole("button", { name: "전송", exact: true }).click();
    await expect(screen.getByRole("button", { name: "그림 크게 보기" })).toBeVisible();
    expect(community.uploadedImages.size).toBe(1);
  });
});
