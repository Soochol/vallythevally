import type { Browser, Locator, Page } from "@playwright/test";
import { type ChatMessageSeed, CommunityFixture, mentionIn, type SeatOptions } from "./fixtures/community";
import { expect, pollSaved, test, type Scenario } from "./harness";
import { PHONE } from "./phone";
import { openAccountSettings } from "./system-menu";

const START = Date.parse("2026-11-09T06:00:00+09:00");
const DESKTOP = { viewport: { width: 1440, height: 900 } } as const;
const SELF = "acct-user-1";

test.use(DESKTOP);

const said = (id: number, accountId: string | null, authorName: string, body: string, patch: Partial<ChatMessageSeed> = {}): ChatMessageSeed => ({
  id, accountId, authorName, authorIsOperator: false, isMine: false, body, hidden: false, createdAtMs: START + id * 60_000, ...patch,
});

const calling = (id: number, accountId: string, authorName: string, target: string, targetId: string | null): ChatMessageSeed => {
  const body = `@${target} 이것 좀 보세요 ${id}`;
  return said(id, accountId, authorName, body, { mentions: [mentionIn(body, target, targetId)] });
};

const rail = (page: Page) => page.getByRole("navigation", { name: "옆 막대" });
const chatButton = (page: Page) => rail(page).getByRole("button", { name: /^채팅/ });
const chatWindow = (page: Page) => page.getByTestId("chat-window");
const composer = (scope: Page | Locator) => scope.getByRole("combobox", { name: "채팅 메시지" });
const people = (page: Page) => page.getByRole("listbox", { name: "부를 사람" });
const row = (scope: Page | Locator, id: number) => scope.locator(`.ch-m[data-message-id="${id}"]`);
const bubble = (scope: Page | Locator, id: number) => row(scope, id).locator(".ch-b");
const callsButton = (scope: Page | Locator) => scope.getByRole("button", { name: /^나를 부른 말/ });
const railMark = (page: Page) => chatButton(page).getByTestId("chat-call-mark");
const myInfo = (page: Page) => page.getByRole("dialog", { name: "시스템 설정", exact: true }).getByRole("region", { name: "내 정보" });
const chatPosts = (scenario: Scenario) => scenario.requests.filter((request) => request.method() === "POST" && new URL(request.url()).pathname === "/v1/community/chat");
const sentChats = (scenario: Scenario) => chatPosts(scenario).map((request) => request.postDataJSON() as { body: string; mentions?: { accountId: string; start: number; length: number }[] });
const seenPosts = (scenario: Scenario) => scenario.requests.filter((request) => new URL(request.url()).pathname === "/v1/community/chat/calls/seen").length;
const fillOf = (target: Locator) => target.evaluate((node) => getComputedStyle(node).backgroundColor);

async function openChat(page: Page) {
  await page.goto("/chart");
  await chatButton(page).click();
  await expect(chatWindow(page)).toBeVisible();
}

async function seatPage(browser: Browser, community: CommunityFixture, seat: SeatOptions) {
  const context = await browser.newContext(DESKTOP);
  await community.seat(context, seat);
  return { context, page: await context.newPage() };
}

async function screenshot(page: Page, name: string) {
  const directory = process.env.VALLY_CALL_SHOTS;
  if (directory) await page.screenshot({ path: `${directory}/${name}.png` });
}

test("로그인 이름이 홍길동인 계정이 schu로 정하면 다른 계정은 채팅·글·댓글에서 schu를 본다", async ({ page, browser, scenario }) => {
  const community = new CommunityFixture(scenario, { providerName: "홍길동", nickname: null });
  await page.goto("/chart");
  await openAccountSettings(page);
  await myInfo(page).getByRole("button", { name: "닉네임 정하기" }).click();
  await myInfo(page).getByRole("textbox", { name: "닉네임" }).fill("schu");
  await myInfo(page).getByRole("button", { name: "저장" }).click();
  await expect(myInfo(page).getByText("schu", { exact: true })).toBeVisible();
  await expect(myInfo(page).getByRole("button", { name: "닉네임 바꾸기" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(myInfo(page)).toHaveCount(0);

  await chatButton(page).click();
  await composer(chatWindow(page)).fill("장 시작합니다");
  await composer(chatWindow(page)).press("Enter");
  await expect(chatWindow(page)).toContainText("장 시작합니다");
  await chatButton(page).click();

  await page.goto("/board");
  await page.getByRole("button", { name: "글쓰기", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "글쓰기" });
  await editor.getByRole("textbox", { name: "제목" }).fill("오늘 장 이야기");
  await editor.getByPlaceholder("내용을 입력하세요").fill("분위기가 좋습니다");
  await editor.getByRole("button", { name: "등록", exact: true }).click();
  await expect(editor).toHaveCount(0);
  await page.getByText("오늘 장 이야기").first().click();
  await page.getByPlaceholder("댓글을 입력하세요").fill("첫 댓글");
  await page.getByRole("button", { name: "등록", exact: true }).click();
  await expect(page.getByText("첫 댓글")).toBeVisible();

  const other = await seatPage(browser, community, { accountId: "acct-other", nickname: "구경꾼" });
  try {
    await other.page.goto("/board");
    await other.page.getByText("오늘 장 이야기").first().click();
    await expect(other.page.getByText("첫 댓글")).toBeVisible();
    await expect(other.page.getByRole("button", { name: /^schu/ }).first()).toBeVisible();
    await expect(other.page.getByText("홍길동")).toHaveCount(0);
    await chatButton(other.page).click();
    await expect(chatWindow(other.page).getByRole("button", { name: "schu 활동 기록 보기" }).first()).toBeVisible();
    await expect(other.page.getByText("홍길동")).toHaveCount(0);
  } finally {
    await other.context.close();
  }
});

test("로그인 이름만 있는 계정은 빈 입력의 닉네임 창이 열리고 13자는 거절하며 정한 이름으로 보낸다", async ({ page, scenario }) => {
  new CommunityFixture(scenario, { providerName: "홍길동", nickname: null });
  await openChat(page);
  await composer(chatWindow(page)).fill("첫 인사");
  await composer(chatWindow(page)).press("Enter");

  const dialog = page.getByRole("dialog", { name: "커뮤니티 닉네임 정하기" });
  const input = dialog.getByRole("textbox", { name: "닉네임" });
  await expect(input).toHaveValue("");
  await input.fill("가".repeat(13));
  await dialog.getByRole("button", { name: "저장" }).click();
  await expect(dialog.getByRole("alert")).toContainText("최대 12자");
  expect(chatPosts(scenario)).toHaveLength(0);

  await input.fill("운영자");
  await dialog.getByRole("button", { name: "저장" }).click();
  await expect(dialog.getByRole("alert")).toHaveText("사용할 수 없는 예약 닉네임입니다");

  await input.fill("schu");
  await dialog.getByRole("button", { name: "저장" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(chatWindow(page)).toContainText("첫 인사");
  await expect(chatWindow(page)).not.toContainText("홍길동");
});

const SPEAKERS: readonly ChatMessageSeed[] = [
  said(1, "acct-moon", "달토끼", "안녕하세요"),
  said(2, "acct-star", "별빛", "반가워요"),
  said(3, SELF, "개미투자자", "제가 쓴 말"),
  said(4, "acct-muted", "차단된사람", "안 보이는 말"),
  said(5, null, "탈퇴한 사용자", "예전 말"),
  said(6, "acct-candy", "별사탕", "오늘 어때요"),
  said(7, "acct-moon", "달토끼", "좋아 보여요"),
];

test("@ 목록은 최근에 말한 순서로 열리고 좁혀지며 화살표·Enter·누르기로 고른다", async ({ page, scenario }) => {
  new CommunityFixture(scenario, {
    chatMessages: SPEAKERS,
    mutes: [{ accountId: "acct-muted", displayName: "차단된사람", level: null, createdAtMs: START }],
  });
  await openChat(page);
  await expect(row(chatWindow(page), 7)).toBeVisible();
  const input = composer(chatWindow(page));
  const options = people(page).getByRole("option");

  await input.pressSequentially("@");
  await expect(options).toHaveText(["달토끼", "별사탕", "별빛"]);
  await screenshot(page, "at-list");

  await input.pressSequentially("별");
  await expect(options).toHaveText(["별사탕", "별빛"]);
  await expect(options.first()).toHaveAttribute("aria-selected", "true");
  await input.press("ArrowDown");
  await expect(options.nth(1)).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(input).toHaveValue("@별빛 ");
  await expect(people(page)).toHaveCount(0);
  expect(chatPosts(scenario)).toHaveLength(0);

  await input.pressSequentially("@");
  await options.filter({ hasText: "달토끼" }).click();
  await expect(input).toHaveValue("@별빛 @달토끼 ");
  await expect(input).toBeFocused();

  await input.pressSequentially("@");
  await expect(people(page)).toBeVisible();
  await input.press("Escape");
  await expect(people(page)).toHaveCount(0);
  await expect(chatWindow(page)).toBeVisible();

  await input.fill("mail a@");
  await expect(people(page)).toHaveCount(0);
});

test("한글을 조합하는 중의 Enter는 보내지도 고르지도 않는다", async ({ page, context, scenario }) => {
  new CommunityFixture(scenario, { chatMessages: SPEAKERS });
  await openChat(page);
  await expect(row(chatWindow(page), 7)).toBeVisible();
  const input = composer(chatWindow(page));
  const ime = await context.newCDPSession(page);

  await input.pressSequentially("@");
  await ime.send("Input.imeSetComposition", { text: "별", selectionStart: 1, selectionEnd: 1 });
  await expect(input).toHaveValue("@별");
  await expect(people(page)).toBeVisible();
  await input.press("Enter");
  await expect(input).toHaveValue("@별");
  await expect(people(page)).toBeVisible();

  await input.fill("");
  await ime.send("Input.imeSetComposition", { text: "네", selectionStart: 1, selectionEnd: 1 });
  await expect(input).toHaveValue("네");
  await input.press("Enter");
  await expect(input).toHaveValue("네");
  expect(chatPosts(scenario)).toHaveLength(0);

  await ime.send("Input.insertText", { text: "네" });
  await input.press("Enter");
  await expect(input).toHaveValue("");
  expect(sentChats(scenario).map((sent) => sent.body)).toEqual(["네"]);
});

test("Shift+Enter는 줄을 바꿔 입력칸을 늘리고 Enter는 여러 줄을 그대로 보낸다", async ({ page, scenario }) => {
  new CommunityFixture(scenario, { nickname: "schu" });
  await openChat(page);
  const input = composer(chatWindow(page));
  const heightOf = (target: Locator) => target.evaluate((node) => node.getBoundingClientRect().height);
  const form = chatWindow(page).locator(".ch-send-form");
  expect(await heightOf(form)).toBe(42);
  await input.pressSequentially("첫 줄");
  await input.press("Shift+Enter");
  await input.pressSequentially("둘째 줄");
  await expect(input).toHaveValue("첫 줄\n둘째 줄");
  expect(await heightOf(form)).toBeGreaterThan(55);
  expect(sentChats(scenario)).toEqual([]);
  await screenshot(page, "multiline-draft");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  expect(sentChats(scenario).map(({ body }) => body)).toEqual(["첫 줄\n둘째 줄"]);
  expect(await heightOf(form)).toBe(42);
  const sent = chatWindow(page).locator(".ch-m[data-mine='true'] .ch-b-text").last();
  expect(await sent.evaluate((node) => (node as HTMLElement).innerText)).toBe("첫 줄\n둘째 줄");
  await screenshot(page, "multiline-sent");
});

test("종에서 고른 채팅 소리는 시스템 설정의 소리와 같은 값이고 거기서 소리 종류를 바꾼다", async ({ page, scenario }) => {
  new CommunityFixture(scenario, { nickname: "schu" });
  await openChat(page);
  const bell = chatWindow(page).getByRole("button", { name: "채팅 알림" });
  const lastSaved = () => scenario.requests.filter((request) => request.method() === "PUT").map((request) => request.postData() ?? "").findLast((body) => body.includes('"sounds"')) ?? "";
  await bell.click();
  const alerts = page.getByRole("dialog", { name: "채팅 알림" });
  await expect(alerts.getByRole("button", { name: "부를 때만" })).toHaveAttribute("aria-pressed", "true");
  await alerts.getByRole("button", { name: "모든 채팅" }).click();
  await pollSaved(lastSaved).toContain('"chat":"all"');
  await screenshot(page, "chat-alerts");

  await alerts.getByRole("button", { name: /^채팅 소리 종류 바꾸기/ }).click();
  const settings = page.getByRole("dialog", { name: "시스템 설정", exact: true });
  const scope = settings.getByRole("radiogroup", { name: "채팅 소리 낼 때" });
  await expect(scope.getByRole("radio", { name: "모든 채팅" })).toHaveAttribute("aria-checked", "true");
  const soundRow = settings.getByTestId("sound-row-chat");
  await soundRow.getByRole("button", { name: "채팅 소리 바꾸기" }).click();
  await soundRow.getByRole("button", { name: "물방울", exact: true }).click();
  await pollSaved(lastSaved).toContain('"chat":{"choice":"drop"');
  await scope.scrollIntoViewIfNeeded();
  await screenshot(page, "chat-sound-settings");
  await scope.getByRole("radio", { name: "끄기" }).click();
  await pollSaved(lastSaved).toContain('"chat":"off"');
});

test("처음에는 나를 부른 채팅에만 소리가 나고, 끄면 불러도 나지 않는다", async ({ page, scenario }) => {
  await page.addInitScript(() => {
    const tone = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function () {
      document.documentElement.dataset.tones = String(Number(document.documentElement.dataset.tones ?? "0") + 1);
      return tone.call(this);
    };
  });
  const community = new CommunityFixture(scenario, { chatMessages: [said(1, "acct-moon", "달토끼", "안녕하세요")] });
  await openChat(page);
  await expect(row(chatWindow(page), 1)).toBeVisible();
  await pollSaved(() => community.liveWaitingCount).toBeGreaterThanOrEqual(1);
  const tones = () => page.evaluate(() => Number(document.documentElement.dataset.tones ?? "0"));

  community.pushChatMessage(said(2, "acct-moon", "달토끼", "보통 말"));
  await expect(row(chatWindow(page), 2)).toBeVisible();
  expect(await tones()).toBe(0);
  community.pushChatMessage(calling(3, "acct-moon", "달토끼", "개미투자자", SELF));
  await expect.poll(tones).toBe(2);

  await chatWindow(page).getByRole("button", { name: "채팅 알림" }).click();
  await page.getByRole("dialog", { name: "채팅 알림" }).getByRole("button", { name: "끄기" }).click();
  await page.keyboard.press("Escape");
  await pollSaved(() => community.liveWaitingCount).toBeGreaterThanOrEqual(1);
  community.pushChatMessage(calling(4, "acct-moon", "달토끼", "개미투자자", SELF));
  await expect(row(chatWindow(page), 4)).toBeVisible();
  expect(await tones()).toBe(2);
});

test("같은 닉네임 가운데 고른 계정을 보내고 직접 친 @이름은 부르기 없이 보낸다", async ({ page, scenario }) => {
  const community = new CommunityFixture(scenario, {
    chatMessages: [said(1, "acct-kim-1", "kim", "먼저 온 kim"), said(2, "acct-kim-2", "kim", "나중에 온 kim")],
  });
  await openChat(page);
  await expect(row(chatWindow(page), 2)).toBeVisible();
  const input = composer(chatWindow(page));
  await input.pressSequentially("@ki");
  await expect(people(page).getByRole("option")).toHaveText(["kim", "kim"]);
  await people(page).getByRole("option").nth(1).click();
  await input.press("Enter");
  await expect(input).toHaveValue("");
  expect(sentChats(scenario)).toEqual([expect.objectContaining({ body: "@kim", mentions: [{ accountId: "acct-kim-1", start: 0, length: 4 }] })]);

  community.resetChatCooldown();
  await page.reload();
  await expect(row(chatWindow(page), 2)).toBeVisible();
  await composer(chatWindow(page)).pressSequentially("@kim 안녕");
  await composer(chatWindow(page)).press("Enter");
  await expect(composer(chatWindow(page))).toHaveValue("");
  const typed = sentChats(scenario)[1]!;
  expect(typed.body).toBe("@kim 안녕");
  expect(typed.mentions).toBeUndefined();
});

test("이름을 눌러 연 카드의 부르기는 @이름을 넣고 입력으로 돌아가며 운영자도 부를 수 있다", async ({ page, scenario }) => {
  new CommunityFixture(scenario, {
    chatMessages: [said(1, "acct-moon", "달토끼", "안녕하세요"), said(2, "acct-op", "지기", "안내드립니다", { authorIsOperator: true })],
  });
  await openChat(page);
  const input = composer(chatWindow(page));
  await input.fill("저기");
  await chatWindow(page).getByRole("button", { name: "달토끼 활동 기록 보기" }).first().click();
  await page.getByRole("dialog", { name: "달토끼 활동 기록" }).getByRole("button", { name: "부르기" }).click();
  await expect(input).toHaveValue("저기 @달토끼 ");
  await expect(input).toBeFocused();
  await expect(people(page)).toHaveCount(0);

  await chatWindow(page).getByRole("button", { name: "지기 활동 기록 보기" }).first().click();
  await page.getByRole("dialog", { name: "지기 활동 기록" }).getByRole("button", { name: "부르기" }).click();
  await expect(input).toHaveValue("저기 @달토끼 @지기 ");
  await input.press("Enter");
  await expect(input).toHaveValue("");
  expect(sentChats(scenario)[0]!.mentions).toEqual([
    { accountId: "acct-moon", start: 3, length: 4 },
    { accountId: "acct-op", start: 8, length: 3 },
  ]);
});

test("부른 말은 불린 사람의 화면에만 옅게 칠해지고 두 테마에서 보통 말·내 말과 다르다", async ({ page, browser, scenario }) => {
  const community = new CommunityFixture(scenario, {
    nickname: "schu",
    chatMessages: [said(1, "acct-moon", "달토끼", "안녕하세요"), said(2, SELF, "schu", "제 말입니다")],
  });
  const caller = await seatPage(browser, community, { accountId: "acct-caller", nickname: "부른이" });
  const bystander = await seatPage(browser, community, { accountId: "acct-bystander", nickname: "구경꾼" });
  try {
    await openChat(page);
    await openChat(bystander.page);
    await openChat(caller.page);
    await expect(row(chatWindow(page), 2)).toBeVisible();
    await expect(row(chatWindow(bystander.page), 2)).toBeVisible();
    await pollSaved(() => community.liveWaitingCount).toBeGreaterThanOrEqual(3);

    const input = composer(chatWindow(caller.page));
    await input.pressSequentially("@sc");
    await people(caller.page).getByRole("option", { name: "schu" }).click();
    await input.pressSequentially("확인해 주세요");
    await input.press("Enter");

    await expect(row(chatWindow(page), 3)).toHaveAttribute("data-calls-me", /.*/);
    await expect(row(chatWindow(bystander.page), 3)).toBeVisible();
    await expect(row(chatWindow(bystander.page), 3)).not.toHaveAttribute("data-calls-me", /.*/);
    await expect(row(chatWindow(caller.page), 3)).not.toHaveAttribute("data-calls-me", /.*/);
    for (const theme of ["dark", "light"]) {
      await page.locator("html").evaluate((node, value) => { node.dataset.theme = value; }, theme);
      const called = await fillOf(bubble(chatWindow(page), 3));
      expect(called).not.toBe(await fillOf(bubble(chatWindow(page), 1)));
      expect(called).not.toBe(await fillOf(bubble(chatWindow(page), 2)));
      await screenshot(page, `called-${theme}`);
    }
    await screenshot(bystander.page, "not-called");
  } finally {
    await caller.context.close();
    await bystander.context.close();
  }
});

test("나를 부른 말 단추는 처음 50개보다 앞의 말까지 차례로 데려가며 줄다가 사라진다", async ({ page, scenario }) => {
  const history = Array.from({ length: 320 }, (_, index) => {
    const id = index + 1;
    return [10, 40, 280].includes(id)
      ? calling(id, "acct-moon", "달토끼", "개미투자자", SELF)
      : said(id, id === 5 ? "acct-other" : "acct-moon", id === 5 ? "지나가던이" : "달토끼", `흐름 ${id}`);
  });
  new CommunityFixture(scenario, { chatMessages: history });
  await openChat(page);
  const panel = chatWindow(page);
  await expect(row(panel, 320)).toBeVisible();
  await expect(row(panel, 40)).toHaveCount(0);
  await expect(callsButton(panel)).toHaveText("나를 부른 말 3");

  await callsButton(panel).click();
  await expect(row(panel, 280)).toBeInViewport();
  await expect(callsButton(panel)).toHaveText("나를 부른 말 2");

  await callsButton(panel).click();
  await expect(row(panel, 40)).toBeInViewport();
  await expect(callsButton(panel)).toHaveText("나를 부른 말 1");
  await expect(row(panel, 320)).toHaveCount(1);

  await callsButton(panel).click();
  await expect(row(panel, 10)).toBeInViewport();
  await expect(callsButton(panel)).toHaveCount(0);

  await panel.getByRole("button", { name: "지나가던이 활동 기록 보기" }).click();
  await page.getByRole("dialog", { name: "지나가던이 활동 기록" }).getByRole("button", { name: "차단" }).click();
  await expect(row(panel, 5)).toHaveCount(0);
  await expect(row(panel, 10)).toHaveCount(1);
  await expect(row(panel, 320)).toHaveCount(1);
});

test("새 채팅 표시를 꺼도 부르면 옆 막대에 @ 표시가 뜨고 다른 기기에서 보거나 지우면 사라진다", async ({ page, browser, scenario }) => {
  const community = new CommunityFixture(scenario, { chatMessages: [said(1, "acct-moon", "달토끼", "안녕하세요")] });
  await openChat(page);
  await chatWindow(page).getByRole("button", { name: "채팅 알림" }).click();
  await page.getByRole("switch", { name: "새 채팅 수 표시" }).click();
  await page.keyboard.press("Escape");
  await chatWindow(page).getByRole("button", { name: "채팅 창 닫기" }).click();
  await pollSaved(() => community.liveWaitingCount).toBeGreaterThanOrEqual(1);
  await expect(railMark(page)).toHaveCount(0);

  community.pushChatMessage(calling(2, "acct-moon", "달토끼", "개미투자자", SELF));
  await expect(railMark(page)).toBeVisible();
  await expect(railMark(page)).toContainText("나를 부른 말 있음");
  await expect(chatButton(page).locator(".page-rail-badge")).toHaveCount(0);
  await screenshot(page, "rail-mark");

  const phoneAway = await seatPage(browser, community, { accountId: SELF, nickname: "개미투자자" });
  try {
    await openChat(phoneAway.page);
    await expect(row(chatWindow(phoneAway.page), 2)).toBeVisible();
    await expect(railMark(page)).toHaveCount(0);
  } finally {
    await phoneAway.context.close();
  }

  const second = community.pushChatMessage(calling(3, "acct-moon", "달토끼", "개미투자자", SELF));
  await expect(railMark(page)).toBeVisible();
  community.deleteChatMessage(second.id);
  await expect(railMark(page)).toHaveCount(0);
});

test("창이 투명하게 열리는 동안 화면에 든 부름도 창이 다 열리면 본 것이 된다", async ({ page, scenario }) => {
  const community = new CommunityFixture(scenario, { chatMessages: [said(1, "acct-moon", "달토끼", "안녕하세요")] });
  await page.goto("/chart");
  await pollSaved(() => community.liveWaitingCount).toBeGreaterThanOrEqual(1);
  community.pushChatMessage(calling(2, "acct-moon", "달토끼", "개미투자자", SELF));
  await expect(railMark(page)).toBeVisible();
  await page.addStyleTag({ content: ".comm-chat-window { animation-delay:1s !important; animation-fill-mode:backwards !important; }" });

  await chatButton(page).click();
  await expect(row(chatWindow(page), 2)).toBeVisible();
  await expect.poll(() => seenPosts(scenario)).toBe(1);
  await expect(railMark(page)).toHaveCount(0);
});

test("부르기를 누르면 지금 이름의 카드가 열리고 탈퇴한 사람의 자리는 글자다", async ({ page, scenario }) => {
  const renamed = "@옛이름 그리고 @떠난이 보세요";
  new CommunityFixture(scenario, {
    names: { "acct-renamed": "새이름" },
    chatMessages: [said(1, "acct-moon", "달토끼", renamed, { mentions: [mentionIn(renamed, "옛이름", "acct-renamed"), mentionIn(renamed, "떠난이", null)] })],
  });
  await openChat(page);
  const message = bubble(chatWindow(page), 1);
  await expect(message).toContainText("@새이름 그리고 탈퇴한 사용자 보세요");
  await expect(message.getByRole("button", { name: /탈퇴한 사용자/ })).toHaveCount(0);
  await message.getByRole("button", { name: "@새이름" }).click();
  const card = page.getByRole("dialog", { name: "새이름 활동 기록" });
  await expect(card).toBeVisible();
  await expect(card.getByRole("button", { name: "신고" })).toHaveCount(0);
  await card.getByRole("button", { name: "부르기" }).click();
  await expect(composer(chatWindow(page))).toHaveValue("@새이름 ");
});

test.describe("휴대폰", () => {
  test.use(PHONE);

  test("부르면 아래 내 것 칸과 채팅 줄에 표시가 뜨고 말을 보면 사라진다", async ({ page, scenario }) => {
    const community = new CommunityFixture(scenario, { chatMessages: [said(1, "acct-moon", "달토끼", "안녕하세요")] });
    await page.goto("/market");
    await expect(page.getByRole("main", { name: "시장", exact: true })).toBeVisible();
    await pollSaved(() => community.liveWaitingCount).toBeGreaterThanOrEqual(1);
    const meTab = page.getByTestId("phone-tab-bar").locator('[data-phone-tab="me"]');
    await expect(meTab.getByTestId("chat-call-mark")).toHaveCount(0);

    community.pushChatMessage(calling(2, "acct-moon", "달토끼", "개미투자자", SELF));
    await expect(meTab.getByTestId("chat-call-mark")).toBeVisible();
    await expect(meTab).toHaveAccessibleName(/나를 부른 말 있음/);
    await screenshot(page, "phone-mark-me-tab");

    await meTab.click();
    const chatRow = page.locator('[data-me-place="chat"]');
    await expect(chatRow.getByTestId("chat-call-mark")).toBeVisible();
    await screenshot(page, "phone-mark-chat-row");
    await chatRow.click();

    await expect(row(page, 2)).toBeInViewport();
    await expect.poll(() => seenPosts(scenario)).toBe(1);
    await expect(page.getByTestId("chat-call-mark")).toHaveCount(0);
    await composer(page).pressSequentially("@");
    const option = people(page).getByRole("option").first();
    expect((await option.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  });

  test("채팅 위에 종목을 연 동안 불리면 본 것이 되지 않고 종목을 닫아 말이 보이면 본 것이 된다", async ({ page, scenario }) => {
    const community = new CommunityFixture(scenario, { chatMessages: [said(1, "acct-moon", "달토끼", "$삼성전자 어때요")] });
    await page.goto("/?screen=chat");
    await pollSaved(() => community.liveWaitingCount).toBeGreaterThanOrEqual(1);
    await row(page, 1).getByRole("button", { name: /삼성전자/ }).click();
    const close = page.getByRole("button", { name: "종목 닫기" });
    await expect(close).toBeVisible();
    await expect(page.locator('[data-phone-pane="stock"]')).toHaveAttribute("data-phone-live", "true");

    community.pushChatMessage(calling(2, "acct-moon", "달토끼", "개미투자자", SELF));
    await expect(row(page, 2)).toHaveCount(1);
    await expect(page.locator('[data-phone-tab="me"]').getByTestId("chat-call-mark")).toHaveCount(1);
    expect(seenPosts(scenario)).toBe(0);

    await close.click();
    await expect(row(page, 2)).toBeInViewport();
    await expect.poll(() => seenPosts(scenario)).toBe(1);
    await expect(page.getByTestId("chat-call-mark")).toHaveCount(0);
  });

});

test("채팅을 열어 둔 사이 이름을 바꾼 사람의 새 말이 오면 앞선 말도 새 이름으로 보인다", async ({ page, scenario }) => {
  const community = new CommunityFixture(scenario, { chatMessages: [said(1, "acct-moon", "옛이름", "첫 말")] });
  await openChat(page);
  await expect(chatWindow(page)).toContainText("첫 말");
  await pollSaved(() => community.liveWaitingCount).toBeGreaterThanOrEqual(1);
  community.pushChatMessage(said(2, "acct-moon", "schu", "이름 바꾼 뒤의 말"));
  await expect(chatWindow(page)).toContainText("이름 바꾼 뒤의 말");
  await expect(chatWindow(page)).toContainText("schu");
  await expect(chatWindow(page)).not.toContainText("옛이름");
});
