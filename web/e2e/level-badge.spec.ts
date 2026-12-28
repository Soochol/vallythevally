import type { Page } from "@playwright/test";
import { CommunityFixture, type ChatMessageSeed, makeSamplePost } from "./fixtures/community";
import { homeSection } from "./fixtures/home-page";
import { expect, test } from "./harness";
import { PHONE, openPhonePlace } from "./phone";
import { accountPopover, profileButton } from "./system-menu";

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
    authorLevel: 28,
    authorAttendanceDays: 97,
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

async function assertDialogButtonsTouchFriendly(page: Page, dialogName: string): Promise<void> {
  const dialog = page.getByRole("dialog", { name: dialogName });
  await expect(dialog).toBeVisible();
  const report = await dialog.evaluate((el) => {
    const scrollWidth = document.documentElement.scrollWidth;
    const clientWidth = document.documentElement.clientWidth;
    const rect = el.getBoundingClientRect();
    const shortButtons: string[] = [];
    for (const btn of el.querySelectorAll("button")) {
      const style = getComputedStyle(btn);
      if (style.display === "none" || style.visibility === "hidden") continue;
      const box = btn.getBoundingClientRect();
      if (box.width <= 0 || box.height <= 0) continue;
      if (box.height < 43.5) {
        shortButtons.push(`${(btn.textContent ?? "").trim()}:${Math.round(box.height)}px`);
      }
    }
    return {
      scrollWidth,
      clientWidth,
      dialogRight: Math.round(rect.right),
      dialogLeft: Math.round(rect.left),
      shortButtons,
    };
  });
  expect(report.scrollWidth, `${dialogName}: horizontal overflow`).toBeLessThanOrEqual(
    report.clientWidth,
  );
  expect(report.dialogLeft, `${dialogName}: left bound`).toBeGreaterThanOrEqual(0);
  expect(report.dialogRight, `${dialogName}: right bound`).toBeLessThanOrEqual(report.clientWidth + 1);
  expect(report.shortButtons, `${dialogName}: buttons < 44px`).toEqual([]);
}

test.describe("레벨 배지·거래량 고리·활동 기록 팝오버·PC 계정 메뉴", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("글 상세와 댓글에만 Lv. 배지가 보이고 목록·미니 목록·홈 카드에는 보이지 않는다", async ({
    page,
    scenario,
  }) => {
    new CommunityFixture(scenario, {
      accountId: "acct-me",
      nickname: "개미투자자",
      posts: [
        makeSamplePost({
          id: "post-lv-1",
          title: "거래량 고리와 레벨 표시 확인",
          body: "글 상세 본문에서 작성자 레벨 배지가 표시되는지 확인합니다.",
          authorAccount: "acct-star",
          authorName: "별빛트레이더",
          authorLevel: 50,
          voteCount: 30,
          commentCount: 2,
        }),
        makeSamplePost({
          id: "post-lv-2",
          title: "둘째 글",
          body: "목록 노출 확인용 글입니다.",
          authorAccount: "acct-bear",
          authorName: "차트보는곰",
          authorLevel: 37,
          voteCount: 10,
          commentCount: 0,
        }),
      ],
      comments: {
        "post-lv-1": [
          {
            id: "cmt-lv-1",
            postId: "post-lv-1",
            body: "댓글 레벨 확인",
            authorAccount: "acct-bear",
            authorName: "차트보는곰",
            authorIsOperator: false,
            authorLevel: 37,
            isMine: false,
            hidden: false,
            hiddenReason: null,
            createdAtMs: ts(`${BASE_DAY}T09:52:00+09:00`),
          },
        ],
      },
    });

    await page.goto("/");
    const homeCard = homeSection(page.getByTestId("logged-in-home"), "community");
    await expect(homeCard).toContainText("거래량 고리와 레벨 표시 확인");
    await expect(homeCard.locator(".lv-pill")).toHaveCount(0);
    await expect(homeCard).not.toContainText("Lv.");

    await page.goto("/board");
    const boardList = page.getByTestId("board-list");
    await expect(boardList.locator('.bl-row[data-post-id="post-lv-1"]')).toBeVisible();
    await expect(boardList.locator(".lv-pill")).toHaveCount(0);
    await expect(boardList).not.toContainText("Lv.");

    await boardList.locator('.bl-row[data-post-id="post-lv-1"]').click();
    await expect(page).toHaveURL(/\/board\/post-lv-1$/);

    await expect(page.getByTestId("board-list").locator(".lv-pill")).toHaveCount(0);

    const readPane = page.getByTestId("board-read-pane");
    const detailMeta = readPane.locator(".board-detail-meta");
    await expect(detailMeta.locator(".lv-pill")).toHaveText("Lv.50");
    await expect(detailMeta.locator(".lv-pill")).toHaveAttribute("data-level-tier", "5");
    await expect(detailMeta.locator(".ch-av-bar")).toHaveCount(40);

    const commentItem = readPane.locator(".board-comment-item").first();
    await expect(commentItem.locator(".lv-pill")).toHaveText("Lv.37");
    await expect(commentItem.locator(".lv-pill")).toHaveAttribute("data-level-tier", "4");
  });

  test("운영자와 탈퇴 사용자는 채팅·글 상세·댓글·프로필 팝오버·계정 메뉴 어디에서도 레벨이 보이지 않는다", async ({
    page,
    scenario,
  }) => {
    new CommunityFixture(scenario, {
      accountId: "acct-op",
      nickname: "리트레이딩 운영",
      roles: ["operator"],
      posts: [
        makeSamplePost({
          id: "post-op",
          kind: "notice",
          category: "notice",
          pinnedNotice: true,
          title: "운영자 공지 글",
          authorAccount: "acct-op",
          authorName: "리트레이딩 운영",
          authorIsOperator: true,
          authorLevel: null,
        }),
        makeSamplePost({
          id: "post-withdrawn",
          title: "탈퇴한 작성자의 글",
          authorAccount: null,
          authorName: "탈퇴한 사용자",
          authorIsOperator: false,
          authorLevel: null,
        }),
      ],
      comments: {
        "post-op": [
          {
            id: "cmt-op",
            postId: "post-op",
            body: "운영자 댓글",
            authorAccount: "acct-op",
            authorName: "리트레이딩 운영",
            authorIsOperator: true,
            authorLevel: null,
            isMine: true,
            hidden: false,
            hiddenReason: null,
            createdAtMs: ts(`${BASE_DAY}T09:53:00+09:00`),
          },
          {
            id: "cmt-withdrawn",
            postId: "post-op",
            body: "탈퇴자 댓글",
            authorAccount: null,
            authorName: "탈퇴한 사용자",
            authorIsOperator: false,
            authorLevel: null,
            isMine: false,
            hidden: false,
            hiddenReason: null,
            createdAtMs: ts(`${BASE_DAY}T09:54:00+09:00`),
          },
        ],
      },
      chatMessages: [
        sampleChat(1, `${BASE_DAY}T09:10:00+09:00`, {
          accountId: "acct-op-2",
          authorName: "리트레이딩 운영2",
          authorIsOperator: true,
          authorLevel: null,
          authorAttendanceDays: null,
          body: "운영자 채팅 안내",
        }),
        sampleChat(2, `${BASE_DAY}T09:11:00+09:00`, {
          accountId: null,
          authorName: "탈퇴한 사용자",
          authorIsOperator: false,
          authorLevel: null,
          authorAttendanceDays: null,
          body: "탈퇴자 채팅 메시지",
        }),
      ],
    });

    await page.goto("/board/post-op");
    const readPane = page.getByTestId("board-read-pane");
    await expect(readPane).toContainText("운영자 공지 글");
    await expect(readPane.locator(".lv-pill")).toHaveCount(0);
    await expect(readPane.locator(".ch-av-bar")).toHaveCount(0);

    await readPane.locator(".board-detail-meta .comm-author-btn").click();
    const opDialog = page.getByRole("dialog", { name: "리트레이딩 운영 활동 기록" });
    await expect(opDialog).toBeVisible();
    await expect(opDialog).toContainText("리트레이딩 운영자입니다");
    await expect(opDialog.locator(".lv-pill")).toHaveCount(0);
    await expect(opDialog.locator(".ch-av-bar")).toHaveCount(0);
    await expect(opDialog.getByRole("button")).toHaveCount(0);
    await page.keyboard.press("Escape");

    await page.goto("/board/post-withdrawn");
    await expect(readPane).toContainText("탈퇴한 작성자의 글");
    await expect(readPane.locator(".board-detail-meta .comm-author-btn")).toHaveCount(0);
    await expect(readPane.locator(".lv-pill")).toHaveCount(0);
    await expect(readPane.locator(".ch-av-bar")).toHaveCount(0);

    await page.getByTestId("account-menu-button").click();
    await expect(accountPopover(page)).toBeVisible();
    await expect(page.getByText(/^레벨 \d/)).toHaveCount(0);
    await page.keyboard.press("Escape");

    await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
    const win = page.getByTestId("chat-window");
    await expect(win).toContainText("운영자 채팅 안내");
    await expect(win).toContainText("탈퇴자 채팅 메시지");
    await expect(win.locator(".lv-pill")).toHaveCount(0);
    await expect(win.locator(".ch-av-bar")).toHaveCount(0);
  });

  test("채팅·글 상세·댓글 이름 클릭 시 활동 기록 팝오버가 열리고 일반 신고/차단과 운영자 활동 제한/풀기가 동작한다", async ({
    page,
    browser,
    scenario,
  }) => {
    const sharedProfiles = {
      "acct-star": {
        displayName: "별빛트레이더",
        level: 50,
        attendanceDays: 312,
        postCount: 64,
        commentCount: 180,
        editorPickCount: 3,
      },
      "acct-bear": {
        displayName: "차트보는곰",
        level: 28,
        attendanceDays: 97,
        postCount: 18,
        commentCount: 61,
        editorPickCount: 1,
      },
    };
    const sharedPosts = [
      makeSamplePost({
        id: "post-act-1",
        title: "활동 기록 테스트 글",
        authorAccount: "acct-star",
        authorName: "별빛트레이더",
        authorLevel: 50,
      }),
    ];
    const sharedComments = {
      "post-act-1": [
        {
          id: "cmt-act-1",
          postId: "post-act-1",
          body: "댓글 작성자 팝오버 확인",
          authorAccount: "acct-bear",
          authorName: "차트보는곰",
          authorIsOperator: false,
          authorLevel: 28,
          isMine: false,
          hidden: false,
          hiddenReason: null,
          createdAtMs: ts(`${BASE_DAY}T09:52:00+09:00`),
        },
      ],
    };
    const sharedChats = [
      sampleChat(1, `${BASE_DAY}T09:10:00+09:00`, {
        accountId: "acct-star",
        authorName: "별빛트레이더",
        authorLevel: 50,
        authorAttendanceDays: 312,
        body: "채팅 작성자 팝오버 테스트",
      }),
    ];

    const regularFixture = new CommunityFixture(scenario, {
      accountId: "acct-me",
      nickname: "개미투자자",
      profiles: sharedProfiles,
      posts: sharedPosts,
      comments: sharedComments,
      chatMessages: sharedChats,
    });

    await page.goto("/board/post-act-1");
    const readPane = page.getByTestId("board-read-pane");
    await expect(readPane).toContainText("활동 기록 테스트 글");

    await readPane.locator(".board-detail-meta .comm-author-btn").click();
    const postProfile = page.getByRole("dialog", { name: "별빛트레이더 활동 기록" });
    await expect(postProfile).toBeVisible();
    await postProfile.getByText(/^레벨 \d+ · 출석 312일$/).hover();
    await expect(page.getByRole("tooltip")).toHaveText("레벨은 출석과 글쓰기 기록이고 투자 실력이 아닙니다");
    await expect(postProfile).toContainText("312일");
    await expect(postProfile).toContainText("64");
    await expect(postProfile).toContainText("180");
    await expect(postProfile).toContainText("3");
    await postProfile.getByRole("button", { name: "신고", exact: true }).click();
    await expect(postProfile).toHaveCount(0);
    expect(regularFixture.reports).toHaveLength(1);

    await readPane.locator(".board-comment-item .comm-author-btn").click();
    const commentProfile = page.getByRole("dialog", { name: "차트보는곰 활동 기록" });
    await expect(commentProfile).toBeVisible();
    await expect(commentProfile).toContainText("97일");
    await commentProfile.getByRole("button", { name: "차단", exact: true }).click();
    await expect(commentProfile).toHaveCount(0);
    await expect(readPane).not.toContainText("댓글 작성자 팝오버 확인");

    await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
    const win = page.getByTestId("chat-window");
    const starGroup = win.locator('.ch-grp[data-group-author="acct-star"]');
    await expect(starGroup).not.toContainText("출석");
    await expect(starGroup.locator(".ch-av-bar")).toHaveCount(40);
    await starGroup.locator(".ch-name-btn").click();

    const chatProfile = page.getByRole("dialog", { name: "별빛트레이더 활동 기록" });
    await expect(chatProfile).toBeVisible();
    await chatProfile.getByRole("button", { name: "차단", exact: true }).click();
    await expect(win).not.toContainText("채팅 작성자 팝오버 테스트");

    const opContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await scenario.install(opContext);
      new CommunityFixture(scenario, {
        accountId: "acct-op",
        nickname: "리트레이딩 운영",
        roles: ["operator"],
        profiles: sharedProfiles,
        posts: sharedPosts,
        comments: sharedComments,
        chatMessages: sharedChats,
      });
      const opPage = await opContext.newPage();
      await opPage.goto("/chart");
      await opPage.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
      const opWin = opPage.getByTestId("chat-window");
      await opWin.locator('.ch-grp[data-group-author="acct-star"] .ch-name-btn').click();

      const opProfile = opPage.getByRole("dialog", { name: "별빛트레이더 활동 기록" });
      await expect(opProfile).toBeVisible();
      await opProfile.getByRole("button", { name: "활동 제한", exact: true }).click();

      const sanctionDialog = opPage.getByRole("dialog", { name: "별빛트레이더 활동 제한" });
      await expect(sanctionDialog).toBeVisible();
      await sanctionDialog.getByRole("button", { name: "7일", exact: true }).click();
      await sanctionDialog.getByRole("button", { name: "도배", exact: true }).click();
      await sanctionDialog.getByRole("button", { name: "제한하기", exact: true }).click();

      await expect(opWin.locator('.ch-grp[data-group-author="acct-star"] .ch-lim')).toHaveText("제한 7일");

      await opWin.locator('.ch-grp[data-group-author="acct-star"] .ch-name-btn').click();
      await expect(opProfile.getByRole("button", { name: "제한 풀기", exact: true })).toBeVisible();
      await opProfile.getByRole("button", { name: "제한 풀기", exact: true }).click();
      await expect(opWin.locator('.ch-grp[data-group-author="acct-star"] .ch-lim')).toHaveCount(0);
    } finally {
      await opContext.close();
    }
  });

  test("PC 팝오버에 내 레벨과 남은 점수가, 계정 설정에 오늘 점수와 점수 기준이 보이고 Lv.50은 최고 레벨입니다를 보이며 트리거 아바타는 유지된다", async ({
    page,
    browser,
    scenario,
  }) => {
    new CommunityFixture(scenario, {
      accountId: "acct-me",
      nickname: "개미투자자",
      myLevel: {
        level: 16,
        score: 68,
        currentLevelScore: 68,
        nextLevelScore: 76,
        pointsToNextLevel: 8,
        todayAttendancePoints: 1,
        todayAttendanceMax: 1,
        todayWritingPoints: 2,
        todayWritingMax: 3,
      },
    });

    await page.goto("/chart");
    const trigger = page.getByTestId("account-menu-button");
    await expect(trigger).toBeVisible();
    await expect(trigger.locator(".ch-av")).toHaveCount(0);
    await expect(trigger.locator(".acct-avatar")).toHaveCount(1);

    await trigger.click();
    await expect(accountPopover(page).locator(".ch-av-bar")).toHaveCount(40);
    await expect(profileButton(page)).toContainText("레벨 16, 다음까지 8점");
    await profileButton(page).click();
    const levelCard = page.getByTestId("settings-level");
    await expect(levelCard).toContainText("다음 레벨까지 8점");
    await expect(levelCard).toContainText("오늘 출석 1/1, 글과 댓글 2/3");

    await levelCard.getByText("점수 기준").click();
    await expect(levelCard).toContainText("하루 한 번 접속 1점");
    await expect(levelCard).toContainText("글 2점, 댓글 1점 (하루 3점까지)");
    await expect(levelCard).toContainText("채팅은 점수가 없습니다");
    await expect(levelCard).toContainText("지운 글과 가려진 글의 점수는 뺍니다");

    const maxContext = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      await scenario.install(maxContext);
      new CommunityFixture(scenario, {
        accountId: "acct-max",
        nickname: "별빛트레이더",
        myLevel: {
          level: 50,
          score: 700,
          currentLevelScore: 637,
          nextLevelScore: null,
          pointsToNextLevel: null,
          todayAttendancePoints: 1,
          todayAttendanceMax: 1,
          todayWritingPoints: 3,
          todayWritingMax: 3,
        },
      });
      const maxPage = await maxContext.newPage();
      await maxPage.goto("/chart");
      await maxPage.getByTestId("account-menu-button").click();
      await expect(profileButton(maxPage)).toContainText("레벨 50, 최고 레벨");
      await profileButton(maxPage).click();
      const maxCard = maxPage.getByTestId("settings-level");
      await expect(maxCard).toContainText("최고 레벨입니다");
      await expect(maxCard).not.toContainText("다음 레벨까지");
    } finally {
      await maxContext.close();
    }
  });

  test("작성자 1명과 서로 다른 작성자 20명일 때 글 상세·댓글과 채팅 로딩의 /v1/community/ 요청 수가 같다(N+1 없음)", async ({
    browser,
    scenario,
  }) => {
    const runAndCount = async (authorCount: number) => {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      try {
        await scenario.install(ctx);
        const comments = Array.from({ length: 20 }, (_, i) => {
          const authorIdx = i % authorCount;
          return {
            id: `n1-cmt-${i + 1}`,
            postId: "n1-post",
            body: `댓글 ${i + 1}`,
            authorAccount: `acct-author-${authorIdx}`,
            authorName: `작성자${authorIdx}`,
            authorIsOperator: false,
            authorLevel: (authorIdx % 50) + 1,
            isMine: false,
            hidden: false,
            hiddenReason: null,
            createdAtMs: ts(`${BASE_DAY}T09:10:00+09:00`) + i * 60_000,
          };
        });
        const chatMessages = Array.from({ length: 20 }, (_, i) => {
          const authorIdx = i % authorCount;
          return sampleChat(i + 1, `${BASE_DAY}T09:00:00+09:00`, {
            accountId: `acct-author-${authorIdx}`,
            authorName: `작성자${authorIdx}`,
            authorLevel: (authorIdx % 50) + 1,
            authorAttendanceDays: authorIdx + 5,
            body: `채팅 ${i + 1}`,
            createdAtMs: ts(`${BASE_DAY}T09:00:00+09:00`) + i * 240_000,
          });
        });

        new CommunityFixture(scenario, {
          accountId: "acct-me",
          nickname: "개미투자자",
          posts: [
            makeSamplePost({
              id: "n1-post",
              title: "N+1 검사 글",
              authorAccount: "acct-author-0",
              authorName: "작성자0",
              authorLevel: 12,
              commentCount: 20,
            }),
          ],
          comments: { "n1-post": comments },
          chatMessages,
        });

        const page = await ctx.newPage();
        const communityUrls: string[] = [];
        page.on("request", (req) => {
          const url = new URL(req.url());
          if (url.pathname.startsWith("/v1/community/")) {
            communityUrls.push(`${req.method()} ${url.pathname}`);
          }
        });

        await page.goto("/board/n1-post");
        await expect(page.getByTestId("board-read-pane").locator(".board-comment-item")).toHaveCount(20);
        await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^채팅/ }).click();
        await expect(page.getByTestId("chat-window").locator(".ch-m")).toHaveCount(20);

        return communityUrls;
      } finally {
        await ctx.close();
      }
    };

    const oneAuthorRequests = await runAndCount(1);
    const twentyAuthorRequests = await runAndCount(20);

    expect(oneAuthorRequests.some((url) => url.includes("/profiles/"))).toBe(false);
    expect(twentyAuthorRequests.some((url) => url.includes("/profiles/"))).toBe(false);
    expect([...twentyAuthorRequests].sort()).toEqual([...oneAuthorRequests].sort());
  });
});

test.describe("모바일 레벨 배지·프로필·제재 팝오버 (360×800 / 390×844)", () => {
  test.use(PHONE);

  for (const vp of [
    { label: "360x800", width: 360, height: 800 },
    { label: "390x844", width: 390, height: 844 },
  ] as const) {
    test(`${vp.label}: 채팅과 글 상세에서 가로 넘침 없고 프로필·활동 제한 팝오버 모든 버튼이 44px 이상이다`, async ({
      page,
      browser,
      scenario,
    }) => {
      const longAuthorName = "매우긴닉네임을가진트레이더입니다";
      const seedOpts = {
        profiles: {
          "acct-long": {
            displayName: longAuthorName,
            level: 37,
            attendanceDays: 188,
            postCount: 36,
            commentCount: 92,
            editorPickCount: 1,
          },
        },
        posts: [
          makeSamplePost({
            id: "mob-post-1",
            title: "모바일 글 상세 레벨 표시 확인",
            authorAccount: "acct-long",
            authorName: longAuthorName,
            authorLevel: 37,
            commentCount: 1,
          }),
        ],
        comments: {
          "mob-post-1": [
            {
              id: "mob-cmt-1",
              postId: "mob-post-1",
              body: "모바일 댓글 레벨 확인",
              authorAccount: "acct-long",
              authorName: longAuthorName,
              authorIsOperator: false,
              authorLevel: 37,
              isMine: false,
              hidden: false,
              hiddenReason: null,
              createdAtMs: ts(`${BASE_DAY}T09:52:00+09:00`),
            },
          ],
        },
        chatMessages: [
          sampleChat(1, `${BASE_DAY}T09:10:00+09:00`, {
            accountId: "acct-long",
            authorName: longAuthorName,
            authorLevel: 37,
            authorAttendanceDays: 188,
            body: "모바일 채팅 가로 넘침 확인",
          }),
        ],
      };

      new CommunityFixture(scenario, {
        accountId: "acct-me",
        nickname: "개미투자자",
        ...seedOpts,
      });

      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto("/board/mob-post-1");
      await expect(page.getByRole("heading", { level: 2, name: "모바일 글 상세 레벨 표시 확인" })).toBeVisible();

      const detailCheck = await page.evaluate(() => {
        const scrollWidth = document.documentElement.scrollWidth;
        const clientWidth = document.documentElement.clientWidth;
        const overflowed: string[] = [];
        for (const el of document.querySelectorAll(".phone-board-detail-meta .lv-pill, .phone-board-comment-item .lv-pill, .phone-board-detail-meta .comm-author-btn, .phone-board-comment-item .comm-author-btn")) {
          const rect = el.getBoundingClientRect();
          if (rect.right > clientWidth + 1) overflowed.push(el.textContent ?? "");
        }
        return { scrollWidth, clientWidth, overflowed };
      });
      expect(detailCheck.scrollWidth).toBeLessThanOrEqual(detailCheck.clientWidth);
      expect(detailCheck.overflowed).toEqual([]);

      await page.locator(".phone-board-detail-meta .comm-author-btn").click();
      await assertDialogButtonsTouchFriendly(page, `${longAuthorName} 활동 기록`);
      await page.keyboard.press("Escape");

      await openPhonePlace(page, "채팅");
      const chatPane = page.getByTestId("phone-chat-screen");
      await expect(chatPane).toContainText("모바일 채팅 가로 넘침 확인");

      const chatCheck = await page.evaluate(() => {
        const scrollWidth = document.documentElement.scrollWidth;
        const clientWidth = document.documentElement.clientWidth;
        const overflowed: string[] = [];
        for (const el of document.querySelectorAll(".ch-top .ch-name-btn, .ch-top .ch-t")) {
          const rect = el.getBoundingClientRect();
          if (rect.right > clientWidth + 1) overflowed.push(el.textContent ?? "");
        }
        return { scrollWidth, clientWidth, overflowed };
      });
      expect(chatCheck.scrollWidth).toBeLessThanOrEqual(chatCheck.clientWidth);
      expect(chatCheck.overflowed).toEqual([]);

      await chatPane.locator(".ch-name-btn").first().click();
      await assertDialogButtonsTouchFriendly(page, `${longAuthorName} 활동 기록`);
      await page.keyboard.press("Escape");

      const opContext = await browser.newContext({
        ...PHONE,
        viewport: { width: vp.width, height: vp.height },
      });
      try {
        await scenario.install(opContext);
        new CommunityFixture(scenario, {
          accountId: "acct-op",
          nickname: "리트레이딩 운영",
          roles: ["operator"],
          ...seedOpts,
        });
        const opPage = await opContext.newPage();
        await opPage.goto("/board/mob-post-1");
        await opPage.locator(".phone-board-detail-meta .comm-author-btn").click();
        await assertDialogButtonsTouchFriendly(opPage, `${longAuthorName} 활동 기록`);
        await opPage
          .getByRole("dialog", { name: `${longAuthorName} 활동 기록` })
          .getByRole("button", { name: "활동 제한", exact: true })
          .click();
        await assertDialogButtonsTouchFriendly(opPage, `${longAuthorName} 활동 제한`);
      } finally {
        await opContext.close();
      }
    });
  }
});
