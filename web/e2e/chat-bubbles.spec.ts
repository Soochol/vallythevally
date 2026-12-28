import type { Page } from "@playwright/test";
import { settled } from "./chat-capture";
import {
  CommunityFixture,
  type ChatMessageSeed,
  makeSamplePost,
} from "./fixtures/community";
import { cell, expect, pollSaved, test } from "./harness";
import { expectInputsReadable, PHONE, openPhonePlace } from "./phone";

const BASE_DAY = "2026-11-09";
const ts = (iso: string) => Date.parse(iso);

function sampleChat(
  id: number,
  iso: string,
  patch: Partial<ChatMessageSeed> = {},
): ChatMessageSeed {
  return {
    id,
    accountId: "acct-alpha",
    authorName: "별빛트레이더",
    authorIsOperator: false,
    isMine: false,
    body: `메시지 ${id}`,
    hidden: false,
    createdAtMs: ts(iso),
    voteCount: 0,
    voted: false,
    replyTo: null,
    ...patch,
  };
}

const PHONE_INTERACTIVE_QUERY = [
  "button",
  "input",
  "select",
  "textarea",
  "[role='tab']",
  "[role='option']",
  "[role='switch']",
  "[role='checkbox']",
  "[role='menuitem']",
  "a[href]",
].join(",");

async function measurePhoneChatLayout(page: Page, label: string): Promise<{
  readonly scrollWidth: number;
  readonly clientWidth: number;
  readonly checkedCount: number;
  readonly minHeight: number;
}> {
  const result = await page.evaluate(
    ({ selector }) => {
      const scrollWidth = document.documentElement.scrollWidth;
      const clientWidth = document.documentElement.clientWidth;
      const violations: string[] = [];
      let checkedCount = 0;
      let minHeight = Infinity;

      const hitsElement = (x: number, y: number, el: Element): boolean => {
        const cx = Math.max(0, Math.min(window.innerWidth - 1, x));
        const cy = Math.max(0, Math.min(window.innerHeight - 1, y));
        const top = document.elementsFromPoint(cx, cy)[0];
        return Boolean(top && (el.contains(top) || top.contains(el)));
      };

      for (const el of document.querySelectorAll(selector)) {
        if (el.closest("[inert]")) continue;
        if (el.matches(":disabled") || el.getAttribute("aria-disabled") === "true") continue;
        if (el.matches(".ch-sym, .ch-like, .ch-name")) continue;
        const style = getComputedStyle(el);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.pointerEvents === "none" ||
          Number(style.opacity) === 0
        ) {
          continue;
        }
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) continue;
        if (
          rect.bottom <= 0 ||
          rect.top >= window.innerHeight ||
          rect.right <= 0 ||
          rect.left >= window.innerWidth
        ) {
          continue;
        }
        const cx = Math.max(0, Math.min(window.innerWidth - 1, rect.left + rect.width / 2));
        const cy = Math.max(0, Math.min(window.innerHeight - 1, rect.top + rect.height / 2));
        if (!hitsElement(cx, cy, el)) continue;
        checkedCount += 1;
        minHeight = Math.min(minHeight, rect.height);
        if (rect.height < 43.5) {
          const text = (el.getAttribute("aria-label") ?? el.textContent ?? "")
            .trim()
            .replace(/\s+/g, " ")
            .slice(0, 32);
          const cls =
            typeof el.className === "string" && el.className.trim()
              ? `.${el.className.trim().split(/\s+/).slice(0, 2).join(".")}`
              : "";
          violations.push(
            `${el.tagName.toLowerCase()}${cls}("${text}") ${Math.round(rect.width)}x${Math.round(rect.height)}`,
          );
        }
      }

      return {
        scrollWidth,
        clientWidth,
        checkedCount,
        minHeight: Number.isFinite(minHeight) ? Math.round(minHeight * 10) / 10 : 44,
        violations,
      };
    },
    { selector: PHONE_INTERACTIVE_QUERY },
  );

  expect(result.scrollWidth, `${label}: horizontal overflow`).toBeLessThanOrEqual(
    result.clientWidth,
  );
  expect(result.violations, `${label}: interactive height < 44px`).toEqual([]);
  return {
    scrollWidth: result.scrollWidth,
    clientWidth: result.clientWidth,
    checkedCount: result.checkedCount,
    minHeight: result.minHeight,
  };
}

test.describe("데스크톱 말풍선 채팅과 차단 목록", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("말풍선 3분 묶기, 내 말 오른쪽 정렬, 날짜 및 거래일 정규장 시작·마감 구분선(휴장일 제외)", async ({
    page,
    scenario,
  }) => {
    new CommunityFixture(scenario, {
      accountId: "acct-me",
      nickname: "내계정",
      chatMessages: [
        sampleChat(1, "2026-11-08T08:50:00+09:00", {
          accountId: "acct-alpha",
          authorName: "주말유저",
          body: "일요일 오전 메시지",
        }),
        sampleChat(2, "2026-11-08T09:15:00+09:00", {
          accountId: "acct-alpha",
          authorName: "주말유저",
          body: "일요일 9시 이후 메시지",
        }),
        sampleChat(3, `${BASE_DAY}T08:41:00+09:00`, {
          accountId: "acct-morning",
          authorName: "아침형개미",
          body: "다들 좋은 아침입니다",
        }),
        sampleChat(4, `${BASE_DAY}T08:42:00+09:00`, {
          accountId: "acct-morning",
          authorName: "아침형개미",
          body: "오늘은 외국인 수급부터 보려고요",
        }),
        sampleChat(5, `${BASE_DAY}T09:03:00+09:00`, {
          accountId: "acct-morning",
          authorName: "아침형개미",
          body: "정규장 시작 직후입니다",
        }),
        sampleChat(6, `${BASE_DAY}T15:25:00+09:00`, {
          accountId: "acct-me",
          authorName: "내계정",
          isMine: true,
          body: "내 말은 오른쪽에 보입니다",
        }),
        sampleChat(7, `${BASE_DAY}T15:35:00+09:00`, {
          accountId: "acct-alpha",
          authorName: "별빛트레이더",
          body: "정규장 마감 후 정리합니다",
        }),
        sampleChat(8, "2026-11-10T08:50:00+09:00", {
          accountId: "acct-alpha",
          authorName: "별빛트레이더",
          body: "임시 휴장일 오전",
        }),
        sampleChat(9, "2026-11-10T09:10:00+09:00", {
          accountId: "acct-alpha",
          authorName: "별빛트레이더",
          body: "임시 휴장일 9시 이후",
        }),
      ],
    });
    scenario.on("/api/server-mode", () => ({
      body: {
        mode: "public",
        marketClosedToday: false,
        closedDays: ["20261110"],
        openOverrides: [],
        tradingHours: [],
      },
    }));

    await page.goto("/chart");
    await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
    const win = page.getByTestId("chat-window");
    await expect(win).toBeVisible();

    const dividers = win.locator(".ch-day");
    await expect(dividers).toHaveText([
      "11월 8일 일요일",
      "11월 9일 월요일",
      "09:00 정규장 시작",
      "15:30 정규장 마감",
      "11월 10일 화요일",
    ]);

    const morningGroup = win.locator(".ch-grp[data-group-author='acct-morning']").first();
    await expect(morningGroup.locator(".ch-m")).toHaveCount(2);
    await expect(morningGroup.locator(".ch-t")).toHaveCount(1);
    await expect(morningGroup.locator(".ch-t")).toHaveText("08:41");

    const otherBubbleBox = (await win.locator(".ch-m[data-message-id='5'] .ch-b").boundingBox())!;
    const myBubbleBox = (await win.locator(".ch-m[data-message-id='6'] .ch-b").boundingBox())!;
    expect(myBubbleBox.x).toBeGreaterThan(otherBubbleBox.x);
  });

  test("결정적 미니 캔들 아바타는 새로고침 후 동일하고 탈퇴 사용자는 공통 아바타를 쓴다", async ({
    page,
    scenario,
  }) => {
    new CommunityFixture(scenario, {
      accountId: "acct-me",
      nickname: "내계정",
      chatMessages: [
        sampleChat(1, `${BASE_DAY}T09:10:00+09:00`, {
          accountId: "acct-fixed-candle",
          authorName: "차트보는곰",
          body: "결정적 아바타 확인",
        }),
        sampleChat(2, `${BASE_DAY}T09:11:00+09:00`, {
          accountId: null,
          authorName: "탈퇴한 회원",
          body: "첫 탈퇴 회원 메시지",
        }),
        sampleChat(3, `${BASE_DAY}T09:12:00+09:00`, {
          accountId: null,
          authorName: "탈퇴한 회원",
          body: "둘째 탈퇴 회원 메시지",
        }),
      ],
    });

    await page.goto("/chart");
    await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
    const win = page.getByTestId("chat-window");
    await expect(win).toContainText("결정적 아바타 확인");

    const readAvatar = async (selector: string) =>
      win.locator(selector).evaluate((el) => ({
        kind: el.getAttribute("data-avatar-kind"),
        tone: el.getAttribute("data-avatar-tone"),
        svg: el.querySelector("svg")?.innerHTML ?? "",
      }));

    const firstAccountAvatar = await readAvatar(
      ".ch-grp[data-group-author='acct-fixed-candle'] .ch-av",
    );
    expect(firstAccountAvatar.kind).toBe("account");
    expect(firstAccountAvatar.tone).toBeTruthy();

    const withdrawnAvatars = await win
      .locator(".ch-grp[data-group-author='withdrawn'] .ch-av")
      .evaluateAll((els) =>
        els.map((el) => ({
          kind: el.getAttribute("data-avatar-kind"),
          svg: el.querySelector("svg")?.innerHTML ?? "",
        })),
      );
    expect(withdrawnAvatars).toHaveLength(2);
    expect(withdrawnAvatars[0]!.kind).toBe("withdrawn");
    expect(withdrawnAvatars[0]).toEqual(withdrawnAvatars[1]);

    await page.reload();
    await expect(win).toContainText("결정적 아바타 확인");
    const afterReloadAvatar = await readAvatar(
      ".ch-grp[data-group-author='acct-fixed-candle'] .ch-av",
    );
    expect(afterReloadAvatar).toEqual(firstAccountAvatar);
  });

  test("$종목 시세 칩은 등락률·이동·시세 없음·미존재 원문·중복 조회 방지를 지킨다", async ({
    page,
    scenario,
  }) => {
    const symbolSearchHits: string[] = [];
    scenario.on(
      (url) => url.pathname === "/api/symbols",
      (request) => {
        const q = new URL(request.url()).searchParams.get("q") ?? "";
        symbolSearchHits.push(q);
        if (q === "삼성전자") {
          return {
            body: [
              { code: "005930", name: "삼성전자", market: "kospi", kind: "common", nxtEnabled: true },
            ],
          };
        }
        if (q === "SK하이닉스") {
          return {
            body: [
              { code: "000660", name: "SK하이닉스", market: "kospi", kind: "common", nxtEnabled: true },
            ],
          };
        }
        return { body: [] };
      },
    );
    scenario.on(
      (url) => url.pathname === "/api/quotes",
      () => ({
        body: [
          {
            symbol: "005930",
            price: 75_000,
            change: 1_350,
            changeRate: 1.84,
            volume: 10_000_000,
            updatedAt: 1_794_186_000,
          },
        ],
      }),
    );

    new CommunityFixture(scenario, {
      accountId: "acct-me",
      nickname: "내계정",
      chatMessages: [
        sampleChat(1, `${BASE_DAY}T09:10:00+09:00`, {
          body: "$삼성전자 강세네요",
        }),
        sampleChat(2, `${BASE_DAY}T09:11:00+09:00`, {
          body: "$삼성전자 와 $SK하이닉스 그리고 $없는종목",
        }),
      ],
    });

    await page.goto("/chart?symbol=000660");
    await expect(cell(page)).toHaveAttribute("aria-busy", "false");
    await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
    const win = page.getByTestId("chat-window");

    const samsungChips = win.locator(".ch-sym[data-symbol='005930']");
    await expect(samsungChips).toHaveCount(2);
    await expect(samsungChips.first()).toContainText("삼성전자");
    await expect(samsungChips.first()).toContainText("+1.84%");

    const hynixChip = win.locator(".ch-sym[data-symbol='000660']");
    await expect(hynixChip).toHaveCount(1);
    await expect(hynixChip).toHaveText("SK하이닉스");
    await expect(hynixChip.locator(".ch-sym-rate")).toHaveCount(0);

    await expect(win).toContainText("$없는종목");
    await expect(win.getByRole("button", { name: /없는종목/ })).toHaveCount(0);

    expect(symbolSearchHits.filter((q) => q === "삼성전자")).toHaveLength(1);

    await samsungChips.first().click();
    await expect(cell(page)).toHaveAttribute("aria-label", /삼성전자/);
  });

  test("메시지 추천·취소, 두 컨텍스트 실시간 카운트 동기화, 본인 메시지 추천 불가", async ({
    page,
    browser,
    scenario,
  }) => {
    const community = new CommunityFixture(scenario, {
      accountId: "acct-me",
      nickname: "내계정",
      chatMessages: [
        sampleChat(1, `${BASE_DAY}T09:10:00+09:00`, {
          accountId: "acct-other",
          authorName: "파도타기",
          body: "추천 대상 메시지입니다",
          voteCount: 2,
        }),
        sampleChat(2, `${BASE_DAY}T09:12:00+09:00`, {
          accountId: "acct-me",
          authorName: "내계정",
          isMine: true,
          body: "내 메시지는 추천할 수 없습니다",
          voteCount: 1,
        }),
      ],
    });

    const contextB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await scenario.install(contextB);
      const pageB = await contextB.newPage();

      await Promise.all([page.goto("/chart"), pageB.goto("/chart")]);
      await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
      await pageB.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();

      const winA = page.getByTestId("chat-window");
      const winB = pageB.getByTestId("chat-window");
      await expect(winA).toContainText("추천 대상 메시지입니다");
      await expect(winB).toContainText("추천 대상 메시지입니다");
      await pollSaved(() => community.liveWaitingCount).toBeGreaterThanOrEqual(2);

      const otherMsgA = winA.locator(".ch-m[data-message-id='1']");
      const otherMsgB = winB.locator(".ch-m[data-message-id='1']");
      await expect(otherMsgA.locator(".ch-like")).toHaveText("2");
      await expect(otherMsgB.locator(".ch-like")).toHaveText("2");

      await otherMsgA.locator(".ch-like").click();
      await expect(otherMsgA.locator(".ch-like")).toHaveText("3");
      await expect(otherMsgA.locator(".ch-like")).toHaveAttribute("aria-pressed", "true");
      await expect(otherMsgB.locator(".ch-like")).toHaveText("3");

      await otherMsgA.locator(".ch-like").click();
      await expect(otherMsgA.locator(".ch-like")).toHaveText("2");
      await expect(otherMsgA.locator(".ch-like")).toHaveAttribute("aria-pressed", "false");
      await expect(otherMsgB.locator(".ch-like")).toHaveText("2");

      const ownMsgA = winA.locator(".ch-m[data-message-id='2']");
      await expect(ownMsgA.locator(".ch-like")).toBeDisabled();
      await ownMsgA.hover();
      await expect(ownMsgA.locator(".ch-tools").getByRole("button", { name: "추천" })).toHaveCount(0);
    } finally {
      await contextB.close();
    }
  });

  test("답장 작성·표시와 삭제·차단된 원본의 비공개(unavailable) 응답 검증", async ({
    page,
    scenario,
  }) => {
    const community = new CommunityFixture(scenario, {
      accountId: "acct-me",
      nickname: "내계정",
      chatMessages: [
        sampleChat(1, `${BASE_DAY}T09:10:00+09:00`, {
          accountId: "acct-deleted-author",
          authorName: "원본작성자",
          body: "비밀 원문 내용입니다",
        }),
        sampleChat(2, `${BASE_DAY}T09:11:00+09:00`, {
          accountId: "acct-target",
          authorName: "차단원본유저",
          body: "차단될 원본 메시지입니다",
        }),
        sampleChat(3, `${BASE_DAY}T09:12:00+09:00`, {
          accountId: "acct-replier",
          authorName: "답장러",
          body: "삭제될 메시지에 대한 답장",
          replyToId: 1,
        }),
      ],
    });

    await page.goto("/chart");
    await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
    const win = page.getByTestId("chat-window");

    const msg2 = win.locator(".ch-m[data-message-id='2']");
    await msg2.hover();
    await msg2.getByRole("button", { name: "답장", exact: true }).click();
    await expect(win.getByTestId("chat-reply-preview")).toContainText(
      "차단원본유저 님에게 답장 · 차단될 원본 메시지입니다",
    );

    await win.getByLabel("채팅 메시지").fill("저도 동의합니다");
    await win.getByRole("button", { name: "전송", exact: true }).click();

    const myReply = win.locator(".ch-m[data-mine='true']").last();
    await expect(myReply.locator(".ch-q")).toContainText("차단원본유저");
    await expect(myReply.locator(".ch-q")).toContainText("차단될 원본 메시지입니다");

    community.chatMessages[0] = { ...community.chatMessages[0]!, hidden: true };
    const msg2BeforeBlock = win.locator(".ch-m[data-message-id='2']");
    await msg2BeforeBlock.hover();
    await msg2BeforeBlock.getByRole("button", { name: "더 보기", exact: true }).click();
    const chatResponsePromise = page.waitForResponse(
      (res) =>
        new URL(res.url()).pathname === "/v1/community/chat" && res.request().method() === "GET",
    );
    await page.getByRole("menu", { name: "메시지 동작" }).getByRole("menuitem", { name: "차단하기" }).click();

    const chatRes = await chatResponsePromise;
    const rawJson = await chatRes.text();
    expect(rawJson).not.toContain("원본작성자");
    expect(rawJson).not.toContain("비밀 원문 내용입니다");
    expect(rawJson).not.toContain("차단원본유저");
    expect(rawJson).not.toContain("차단될 원본 메시지입니다");

    await expect(win.locator(".ch-m[data-message-id='3'] .ch-q")).toHaveText(
      "볼 수 없는 메시지입니다",
    );
    await expect(myReply.locator(".ch-q")).toHaveText("볼 수 없는 메시지입니다");
  });

  test("차단 시 채팅·글·댓글 숨김과 되돌리기 토스트, 차단 목록 확인·해제, 새로고침 후 차단 사용자 실시간 무시", async ({
    page,
    scenario,
  }) => {
    const community = new CommunityFixture(scenario, {
      accountId: "acct-me",
      nickname: "내계정",
      chatMessages: [
        sampleChat(1, `${BASE_DAY}T09:10:00+09:00`, {
          accountId: "acct-noisy",
          authorName: "도배계정",
          body: "도배 채팅 메시지",
        }),
        sampleChat(2, `${BASE_DAY}T09:11:00+09:00`, {
          accountId: "acct-clean",
          authorName: "정상유저",
          body: "정상 채팅 메시지",
        }),
      ],
      posts: [
        makeSamplePost({
          id: "p-noisy",
          title: "도배계정의 게시글",
          authorAccount: "acct-noisy",
          authorName: "도배계정",
        }),
        makeSamplePost({
          id: "p-clean",
          title: "정상유저의 게시글",
          authorAccount: "acct-clean",
          authorName: "정상유저",
        }),
      ],
      comments: {
        "p-clean": [
          {
            id: "c-noisy",
            postId: "p-clean",
            body: "도배계정의 댓글",
            authorAccount: "acct-noisy",
            authorName: "도배계정",
            authorIsOperator: false,
            isMine: false,
            hidden: false,
            hiddenReason: null,
            createdAtMs: ts(`${BASE_DAY}T09:20:00+09:00`),
          },
          {
            id: "c-clean",
            postId: "p-clean",
            body: "정상유저의 댓글",
            authorAccount: "acct-clean",
            authorName: "정상유저",
            authorIsOperator: false,
            isMine: false,
            hidden: false,
            hiddenReason: null,
            createdAtMs: ts(`${BASE_DAY}T09:21:00+09:00`),
          },
        ],
      },
    });

    await page.goto("/board/p-clean");
    await expect(page.getByText("도배계정의 댓글")).toBeVisible();

    const rail = page.getByRole("navigation", { name: "옆 막대" });
    const chatButton = rail.getByRole("button", { name: /^채팅/ });
    await chatButton.click();
    const win = page.getByTestId("chat-window");
    await expect(win).toContainText("도배 채팅 메시지");

    const noisyMsg = win.locator(".ch-m[data-message-id='1']");
    await noisyMsg.hover();
    await noisyMsg.getByRole("button", { name: "더 보기", exact: true }).click();
    await page.getByRole("menu", { name: "메시지 동작" }).getByRole("menuitem", { name: "차단하기" }).click();

    await expect(win).not.toContainText("도배 채팅 메시지");
    await expect(win.getByTestId("chat-toast")).toContainText("도배계정 님을 차단했습니다");
    await expect(win.getByTestId("chat-toast").getByRole("button", { name: "되돌리기" })).toBeVisible();
    await expect(page.getByText("도배계정의 댓글")).toHaveCount(0);

    await page.goto("/board");
    await expect(page.getByText("정상유저의 게시글", { exact: true })).toBeVisible();
    await expect(page.getByText("도배계정의 게시글", { exact: true })).toHaveCount(0);

    await win.getByRole("button", { name: "채팅 창 닫기", exact: true }).click();
    await expect(win).toHaveCount(0);

    await page.reload();
    await expect(page.getByText("정상유저의 게시글", { exact: true })).toBeVisible();
    await pollSaved(() => community.liveWaitingCount).toBeGreaterThanOrEqual(1);

    community.pushChatMessage({
      accountId: "acct-noisy",
      authorName: "도배계정",
      authorIsOperator: false,
      isMine: false,
      body: "차단 후 보낸 새 메시지",
      hidden: false,
      createdAtMs: ts(`${BASE_DAY}T10:00:00+09:00`),
    });

    await chatButton.click();
    await expect(win).not.toContainText("차단 후 보낸 새 메시지");
    await expect(chatButton.locator(".page-rail-badge")).toHaveCount(0);

    await win.getByRole("button", { name: "차단 목록", exact: true }).click();
    const blockList = win.getByTestId("chat-block-list");
    await expect(blockList).toContainText("도배계정");
    await expect(blockList).toContainText(/\d{4}\.\d{2}\.\d{2} 차단/);

    await blockList.getByRole("button", { name: "차단 풀기", exact: true }).click();
    await expect(blockList).toContainText("차단한 사람이 없습니다");
    await win.getByRole("button", { name: "채팅으로", exact: true }).click();
    await expect(win).toContainText("도배 채팅 메시지");
  });

  test("연 채로 삭제 기한 2분이 지나면 새 메시지 없이도 내 메시지의 더 보기와 열린 메뉴가 사라진다", async ({
    page,
    scenario,
  }) => {
    await page.clock.install({ time: scenario.now });
    new CommunityFixture(scenario, {
      accountId: "acct-me",
      nickname: "내계정",
      chatMessages: [
        sampleChat(1, `${BASE_DAY}T09:59:00+09:00`, { body: "다른 사람의 메시지" }),
        sampleChat(2, `${BASE_DAY}T09:59:30+09:00`, {
          accountId: "acct-me",
          authorName: "내계정",
          isMine: true,
          body: "방금 쓴 내 메시지",
        }),
      ],
    });

    await page.goto("/chart");
    await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
    const win = page.getByTestId("chat-window");
    const mine = win.locator(".ch-m[data-message-id='2']");
    await mine.hover();
    await mine.getByRole("button", { name: "더 보기", exact: true }).click();
    const menu = page.getByRole("menu", { name: "메시지 동작" });
    await expect(menu.getByRole("menuitem", { name: "삭제", exact: true })).toBeVisible();

    await page.clock.fastForward(150_000);

    await expect(mine.locator("button[aria-label='더 보기']")).toHaveCount(0);
    await expect(menu).toHaveCount(0);
    await expect(mine.locator("button[aria-label='답장']")).toHaveCount(1);
    await expect(win.locator(".ch-m[data-message-id='1'] button[aria-label='더 보기']")).toHaveCount(1);
  });

  for (const menuOpen of [true, false]) {
    test(`내 메시지 메뉴를 ${menuOpen ? "연" : "닫은"} 채 삭제 기한이 지나면 초점이 답장으로 옮겨 가고 Esc로 채팅 창이 닫힌다`, async ({
      page,
      scenario,
    }) => {
      await page.clock.install({ time: scenario.now });
      new CommunityFixture(scenario, {
        accountId: "acct-me",
        nickname: "내계정",
        chatMessages: [
          sampleChat(1, `${BASE_DAY}T09:59:30+09:00`, {
            accountId: "acct-me",
            authorName: "내계정",
            isMine: true,
            body: "방금 쓴 내 메시지",
          }),
        ],
      });

      await page.goto("/chart");
      await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
      const win = page.getByTestId("chat-window");
      const mine = win.locator(".ch-m[data-message-id='1']");
      const more = mine.getByRole("button", { name: "더 보기", exact: true });
      const menu = page.getByRole("menu", { name: "메시지 동작" });
      await mine.hover();
      await more.click();
      await expect(menu.getByRole("menuitem", { name: "삭제", exact: true })).toBeFocused();
      if (!menuOpen) {
        await page.keyboard.press("Escape");
        await expect(menu).toHaveCount(0);
        await expect(more).toBeFocused();
      }

      await page.clock.fastForward(150_000);

      await expect(mine.locator("button[aria-label='더 보기']")).toHaveCount(0);
      await expect(menu).toHaveCount(0);
      await expect(mine.getByRole("button", { name: "답장", exact: true })).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(win).toHaveCount(0);
    });
  }

  test("운영자 메뉴(확인 후 삭제, 활동 제한 폼, 제한 표시·풀기)와 일반 사용자 비노출", async ({
    page,
    browser,
    scenario,
  }) => {
    const community = new CommunityFixture(scenario, {
      accountId: "acct-op",
      nickname: "리트레이딩 운영",
      roles: ["operator"],
      chatMessages: [
        sampleChat(1, `${BASE_DAY}T09:10:00+09:00`, {
          accountId: "acct-target",
          authorName: "규정위반자",
          body: "문제 메시지 1",
        }),
        sampleChat(2, `${BASE_DAY}T09:12:00+09:00`, {
          accountId: "acct-delete-me",
          authorName: "삭제대상자",
          body: "삭제할 메시지 2",
        }),
      ],
    });

    await page.goto("/chart");
    await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
    const win = page.getByTestId("chat-window");
    await expect(win).toContainText("문제 메시지 1");
    await expect(win.getByRole("button", { name: "차단 목록" })).toHaveCount(0);

    const msg2 = win.locator(".ch-m[data-message-id='2']");
    const msg2BubbleBox = (await msg2.locator(".ch-b").boundingBox())!;
    await msg2.hover();
    await msg2.getByRole("button", { name: "더 보기", exact: true }).click();
    await page.mouse.move(10, 10);
    await page.getByRole("menu", { name: "메시지 동작" }).getByRole("menuitem", { name: "메시지 삭제" }).click();

    const confirmDialog = page.getByRole("alertdialog", { name: "메시지 삭제" });
    await expect(confirmDialog).toContainText("모두에게서 삭제할까요?");
    const confirmBox = (await confirmDialog.boundingBox())!;
    expect(confirmBox.x).toBeGreaterThan(msg2BubbleBox.x - 160);
    expect(confirmBox.y).toBeGreaterThan(msg2BubbleBox.y);
    await confirmDialog.getByRole("button", { name: "삭제", exact: true }).click();
    await expect(win).not.toContainText("삭제할 메시지 2");

    const msg1 = win.locator(".ch-m[data-message-id='1']");
    const msg1BubbleBox = (await msg1.locator(".ch-b").boundingBox())!;
    await msg1.hover();
    await msg1.getByRole("button", { name: "더 보기", exact: true }).click();
    await page.mouse.move(10, 10);
    await page.getByRole("menu", { name: "메시지 동작" }).getByRole("menuitem", { name: "활동 제한" }).click();

    const sanctionDialog = page.getByRole("dialog", { name: "규정위반자 활동 제한" });
    await expect(sanctionDialog).toBeVisible();
    const sanctionBox = (await sanctionDialog.boundingBox())!;
    expect(sanctionBox.x).toBeGreaterThan(msg1BubbleBox.x - 160);
    expect(sanctionBox.y).toBeGreaterThan(msg1BubbleBox.y);
    const submitBtn = sanctionDialog.getByRole("button", { name: "제한하기", exact: true });
    await expect(submitBtn).toBeDisabled();

    const deleteCheckbox = sanctionDialog.getByRole("checkbox", {
      name: "이 메시지도 모두에게서 삭제",
    });
    await expect(deleteCheckbox).not.toBeChecked();

    await sanctionDialog.getByRole("button", { name: "7일", exact: true }).click();
    await sanctionDialog.getByRole("button", { name: "도배", exact: true }).click();
    await expect(submitBtn).toBeEnabled();
    await submitBtn.click();

    await expect(win.locator(".ch-grp[data-group-author='acct-target'] .ch-lim")).toHaveText(
      "제한 7일",
    );
    await expect(win).toContainText("문제 메시지 1");

    const regularContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await scenario.install(regularContext);
      const regularFixture = new CommunityFixture(scenario, {
        accountId: "acct-regular",
        nickname: "일반유저",
        roles: [],
        chatMessages: community.chatMessages,
        sanctions: community.sanctions,
      });
      void regularFixture;
      const regularPage = await regularContext.newPage();
      await regularPage.goto("/chart");
      await regularPage
        .getByRole("navigation", { name: "옆 막대" })
        .getByRole("button", { name: /^채팅/ })
        .click();
      const regularWin = regularPage.getByTestId("chat-window");
      await expect(regularWin).toContainText("문제 메시지 1");
      await expect(regularWin.locator(".ch-lim")).toHaveCount(0);

      const regularMsg = regularWin.locator(".ch-m[data-message-id='1']");
      await regularMsg.hover();
      await regularMsg.getByRole("button", { name: "더 보기", exact: true }).click();
      const regularMenu = regularPage.getByRole("menu", { name: "메시지 동작" });
      await expect(regularMenu.getByRole("menuitem")).toHaveText(["신고하기", "차단하기"]);
    } finally {
      await regularContext.close();
    }
  });

  test("채팅 창 기본 크기 380x660(1440x900), 드래그·리사이즈 유지, 1366x768 뷰포트 클램프", async ({
    page,
    scenario,
  }) => {
    new CommunityFixture(scenario, { accountId: "acct-me", nickname: "내계정" });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/chart");
    await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
    const win = page.getByTestId("chat-window");
    await expect(win).toBeVisible();

    await settled(win);
    const default1440 = (await win.boundingBox())!;
    console.log(
      `MEASURE_CHAT_WIN_1440x900=${Math.round(default1440.width)}x${Math.round(default1440.height)}@${Math.round(default1440.x)},${Math.round(default1440.y)}`,
    );
    expect(Math.round(default1440.width)).toBe(380);
    expect(Math.round(default1440.height)).toBe(660);

    await page.setViewportSize({ width: 1366, height: 768 });
    await expect
      .poll(async () => {
        const box = await win.boundingBox();
        if (!box) return false;
        return (
          box.x >= 0 &&
          box.y >= 0 &&
          box.x + box.width <= 1366 &&
          box.y + box.height <= 768
        );
      })
      .toBe(true);
    const clamped1366 = (await win.boundingBox())!;
    console.log(
      `MEASURE_CHAT_WIN_1366x768=${Math.round(clamped1366.width)}x${Math.round(clamped1366.height)}@${Math.round(clamped1366.x)},${Math.round(clamped1366.y)}`,
    );
    expect(clamped1366.x).toBeGreaterThanOrEqual(0);
    expect(clamped1366.y).toBeGreaterThanOrEqual(0);
    expect(clamped1366.x + clamped1366.width).toBeLessThanOrEqual(1366);
    expect(clamped1366.y + clamped1366.height).toBeLessThanOrEqual(768);
  });
});

test.describe("휴대폰 채팅", () => {
  test.use(PHONE);

  const PHONE_COMBOS = [
    { id: "360-dark", width: 360, height: 844, theme: "dark" },
    { id: "360-light", width: 360, height: 844, theme: "light" },
    { id: "390-dark", width: 390, height: 844, theme: "dark" },
    { id: "390-light", width: 390, height: 844, theme: "light" },
  ] as const;

  test("내 것에서 채팅 진입, 탭 도구 줄·차단 목록, 360/390 × 다크/라이트 4조합 넘침 0과 44px 터치 타깃", async ({
    page,
    scenario,
  }) => {
    scenario.on(
      (url) => url.pathname === "/api/symbols",
      () => ({
        body: [
          { code: "005930", name: "삼성전자", market: "kospi", kind: "common", nxtEnabled: true },
        ],
      }),
    );
    scenario.on(
      (url) => url.pathname === "/api/quotes",
      () => ({
        body: [
          {
            symbol: "005930",
            price: 75_000,
            change: 1_350,
            changeRate: 1.84,
            volume: 10_000_000,
            updatedAt: 1_794_186_000,
          },
        ],
      }),
    );

    new CommunityFixture(scenario, {
      accountId: "acct-me",
      nickname: "내계정",
      chatMessages: [
        sampleChat(1, `${BASE_DAY}T09:10:00+09:00`, {
          accountId: "acct-other",
          authorName: "별빛트레이더",
          body: "$삼성전자 오늘 흐름 좋네요",
          voteCount: 3,
        }),
        sampleChat(2, `${BASE_DAY}T09:11:00+09:00`, {
          accountId: "acct-other",
          authorName: "별빛트레이더",
          body: "거래량이 꾸준히 붙는 흐름입니다",
        }),
        sampleChat(3, `${BASE_DAY}T09:12:00+09:00`, {
          accountId: "acct-me",
          authorName: "내계정",
          isMine: true,
          body: "모바일에서도 깔끔합니다",
        }),
      ],
      mutes: [
        {
          accountId: "acct-muted-1",
          displayName: "차단된유저",
          createdAtMs: ts(`${BASE_DAY}T08:00:00+09:00`),
        },
      ],
    });

    await page.goto("/?screen=home");
    await openPhonePlace(page, "채팅");
    const chatScreen = page.getByTestId("phone-chat-screen");
    await expect(chatScreen).toBeVisible();
    await expect(page).toHaveURL(/screen=chat/);
    await expect(chatScreen).toContainText("오늘 흐름 좋네요");
    await expectInputsReadable(page);

    for (const combo of PHONE_COMBOS) {
      await page.setViewportSize({ width: combo.width, height: combo.height });
      await page.evaluate((theme) => {
        document.documentElement.dataset.theme = theme;
      }, combo.theme);
      await expect(page.locator("html")).toHaveAttribute("data-theme", combo.theme);

      const listMetrics = await measurePhoneChatLayout(page, `phone-chat-list@${combo.id}`);
      console.log(
        `MEASURE_PHONE_CHAT list@${combo.id} scroll=${listMetrics.scrollWidth}/${listMetrics.clientWidth} targets=${listMetrics.checkedCount} minH=${listMetrics.minHeight}`,
      );

      const tapBubble = chatScreen.locator(".ch-m[data-message-id='2'] .ch-b");
      await tapBubble.click();
      await expect(
        chatScreen.locator(".ch-m[data-message-id='2'] .ch-tools"),
      ).toBeVisible();
      const toolsMetrics = await measurePhoneChatLayout(page, `phone-chat-tools@${combo.id}`);
      console.log(
        `MEASURE_PHONE_CHAT tools@${combo.id} scroll=${toolsMetrics.scrollWidth}/${toolsMetrics.clientWidth} targets=${toolsMetrics.checkedCount} minH=${toolsMetrics.minHeight}`,
      );
      await tapBubble.click();

      await chatScreen.getByRole("button", { name: "차단 목록", exact: true }).click();
      await expect(chatScreen.getByTestId("chat-block-list")).toContainText("차단된유저");
      const blockMetrics = await measurePhoneChatLayout(page, `phone-chat-blocks@${combo.id}`);
      console.log(
        `MEASURE_PHONE_CHAT blocks@${combo.id} scroll=${blockMetrics.scrollWidth}/${blockMetrics.clientWidth} targets=${blockMetrics.checkedCount} minH=${blockMetrics.minHeight}`,
      );
      await chatScreen.getByRole("button", { name: "채팅으로", exact: true }).click();
    }
  });
});
