import { expect, test } from "./harness";
import { SAMPLE_OPS_STATUS } from "./fixtures/operator/opsData";
import { RequestsFixture, type SeedRequest } from "./fixtures/requests";
import {
  expectInputsReadable,
  expectNoHorizontalScroll,
  expectTouchTargets,
  PHONE,
} from "./phone";

const TINY_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

const HOUR = 60 * 60 * 1000;

function sampleSeeds(now: number): readonly SeedRequest[] {
  return [
    {
      id: "r-answered",
      ownerAccount: "acct-user-1",
      authorName: "개미투자자",
      kind: "bug",
      status: "answered",
      screenContext: {
        screen: "히트맵",
        browser: "Chrome 143 · Windows",
        viewport: "1440×900",
        appVersion: "앱 26.12.3",
      },
      messages: [
        {
          id: "m-1",
          authorRole: "user",
          authorName: "개미투자자",
          body: "히트맵에서 테마를 접으면 스크롤이 맨 위로 올라갑니다\n아래쪽 테마를 접을 때마다 불편합니다.",
          createdAtMs: now - 5 * HOUR,
        },
        {
          id: "m-2",
          authorRole: "ops",
          authorName: "리트레이딩 운영",
          body: "같은 증상을 확인했습니다. 고치겠습니다.",
          createdAtMs: now - 2 * HOUR,
        },
      ],
      hasUnreadReply: true,
    },
    {
      id: "r-old-wait",
      ownerAccount: "acct-user-2",
      authorName: "파도타기",
      kind: "feature",
      status: "waiting",
      messages: [
        {
          id: "m-3",
          authorRole: "user",
          authorName: "파도타기",
          body: "호가창에서 잔량 합계를 숨길 수 있으면 좋겠습니다",
          createdAtMs: now - 26 * HOUR,
        },
      ],
    },
    {
      id: "r-new-wait",
      ownerAccount: "acct-user-3",
      authorName: "수급연구소",
      kind: "bug",
      status: "waiting",
      screenContext: {
        screen: "ETF",
        browser: "Safari 26 · macOS",
        viewport: "1512×945",
        appVersion: "앱 26.12.3",
      },
      messages: [
        {
          id: "m-4",
          authorRole: "user",
          authorName: "수급연구소",
          body: "ETF 화면에서 정렬을 바꾸면 고른 종목이 풀립니다",
          createdAtMs: now - 3 * HOUR,
        },
      ],
    },
  ];
}

test("로그인한 데스크톱 사용자는 옆 막대 게시판 아래 요청사항을 옆 판으로 열고 페이지로 넓힌다", async ({ page, scenario }) => {
  new RequestsFixture(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");

  const rail = page.getByRole("navigation", { name: "옆 막대" });
  const common = rail.locator('[data-group="common"]');
  const item = common.getByRole("button", { name: "요청사항", exact: true });
  await expect(item).toBeVisible();
  const labels = await common.locator("a, button").allInnerTexts();
  expect(labels.map((text) => text.trim())).toEqual(["가격 알림", "채팅", "소식", "게시판", "요청사항"]);

  await item.click();

  await expect(page).toHaveURL(/\/chart$/);
  await expect(item).toHaveAttribute("aria-pressed", "true");
  const panel = page.getByTestId("comm-panel");
  await expect(panel.getByRole("heading", { name: "새 요청" })).toBeVisible();

  await panel.getByRole("button", { name: "요청사항 페이지로", exact: true }).click();

  await expect(page).toHaveURL(/\/requests$/);
  await expect(panel).toHaveCount(0);
  await expect(common.getByRole("link", { name: "요청사항", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.getByRole("main", { name: "요청사항" }).getByRole("heading", { name: "새 요청" })).toBeVisible();
});

test.describe("휴대폰 진입", () => {
  test.use(PHONE);

  test("휴대폰 390×844에서 ☰ 메뉴의 요청사항으로 진입한다", async ({ page, scenario }) => {
    new RequestsFixture(scenario);
    await page.goto("/?screen=home");

    const menuButton = page.getByTestId("phone-menu-button").first();
    await expect(menuButton).toBeVisible();
    await menuButton.click();
    const sheet = page.getByTestId("phone-menu-sheet");
    await expect(sheet).toBeVisible();
    await sheet.getByRole("button", { name: "요청사항", exact: true }).click();
    await expect(page).toHaveURL(/\/requests$/);
    await expect(page.getByTestId("phone-header-title")).toHaveText("요청사항");
    await expect(page.getByRole("heading", { name: "새 요청" })).toBeVisible();

    const bottomBar = page.getByTestId("phone-bottom-bar");
    await expect(bottomBar.getByRole("tab", { name: "새 요청" })).toHaveAttribute("aria-selected", "true");
    await expect(bottomBar.getByRole("tab", { name: "내 요청" })).toHaveAttribute("aria-selected", "false");
  });
});

test("요청을 작성하고 그림을 최대 4장까지 첨부한 뒤 인라인 확인으로 삭제한다", async ({ page, scenario }) => {
  new RequestsFixture(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/requests");

  const main = page.getByRole("main", { name: "요청사항" });
  const submit = main.getByRole("button", { name: "보내기", exact: true });
  await expect(submit).toBeDisabled();

  const textarea = main.getByPlaceholder("어떤 기능이 왜 필요한지 적어 주세요");
  await textarea.fill("첫째 줄 요약입니다\n둘째 줄 상세 설명입니다");
  await expect(submit).toBeEnabled();

  const fileInput = main.locator('input[type="file"]');
  const pngFiles = [1, 2, 3, 4].map((index) => ({
    name: `shot-${index}.png`,
    mimeType: "image/png",
    buffer: TINY_PNG,
  }));
  await fileInput.setInputFiles(pngFiles);
  await expect(main.locator(".rq-thumb")).toHaveCount(4);
  await expect(main.getByRole("button", { name: "그림 추가" })).toBeDisabled();

  await submit.click();
  await expect(page).toHaveURL(/\/requests\/req-1$/);

  const list = main.locator(".rq-list");
  await expect(list).toContainText("첫째 줄 요약입니다");
  await expect(list).toContainText("답변 대기");
  await expect(main.locator(".rq-msg-thumb")).toHaveCount(4);

  await main.getByRole("button", { name: "삭제", exact: true }).click();
  await expect(main).toContainText("답변까지 지웁니다");
  await main.getByRole("button", { name: "삭제", exact: true }).click();

  await expect(page).toHaveURL(/\/requests$/);
  await expect(list).toContainText("보낸 요청이 없습니다");
});

test("오류 종류만 보던 화면 정보를 미리 보여 주고 끄거나 다른 종류를 고르면 전송하지 않는다", async ({ page, scenario }) => {
  const fixture = new RequestsFixture(scenario);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/heatmap");
  await expect(page.getByRole("main", { name: "히트맵" })).toBeVisible();

  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: "요청사항" }).click();
  await page.getByTestId("comm-panel").getByRole("button", { name: "요청사항 페이지로", exact: true }).click();
  const main = page.getByRole("main", { name: "요청사항" });
  const kindGroup = main.getByRole("radiogroup", { name: "종류" });

  await expect(main.getByTestId("request-screen-context")).toHaveCount(0);

  await kindGroup.getByRole("radio", { name: "오류", exact: true }).click();
  const infoBox = main.getByTestId("request-screen-context");
  await expect(infoBox).toBeVisible();
  await expect(infoBox).toContainText("히트맵");
  await expect(infoBox).toContainText("1440×900");
  await expect(infoBox).toContainText("웹 ");

  await expect(infoBox).toHaveRole("switch");
  await expect(infoBox).toBeChecked();
  await infoBox.click();
  await expect(infoBox).not.toBeChecked();

  await main.getByPlaceholder("무엇을 하다가 어떤 문제가 생겼는지 적어 주세요").fill("화면 정보 끄고 보내기");
  await main.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(page).toHaveURL(/\/requests\/req-1$/);
  expect(fixture.createdPayloads[0]?.screenContext).toBeUndefined();

  await main.getByRole("button", { name: "새 요청" }).click();
  await kindGroup.getByRole("radio", { name: "기타", exact: true }).click();
  await expect(main.getByTestId("request-screen-context")).toHaveCount(0);
  await main.getByPlaceholder("궁금한 점이나 하고 싶은 말을 적어 주세요").fill("기타 문의");
  await main.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(page).toHaveURL(/\/requests\/req-2$/);
  expect(fixture.createdPayloads[1]?.screenContext).toBeUndefined();

  await main.getByRole("button", { name: "새 요청" }).click();
  await kindGroup.getByRole("radio", { name: "오류", exact: true }).click();
  await main.getByPlaceholder("무엇을 하다가 어떤 문제가 생겼는지 적어 주세요").fill("화면 정보 켜고 보내기");
  await main.getByRole("button", { name: "보내기", exact: true }).click();
  await expect(page).toHaveURL(/\/requests\/req-3$/);
  expect(fixture.createdPayloads[2]?.screenContext?.screen).toBe("히트맵");
  await expect(main.locator(".rq-screen")).toContainText("히트맵");
});

test("운영자 답변이 오면 소식 알림으로 해당 요청을 열고 추가 글을 쓰면 답변 대기로 돌아간다", async ({ page, scenario }) => {
  const fixture = new RequestsFixture(scenario, {
    requests: [
      {
        id: "r-user-1",
        ownerAccount: "acct-user-1",
        authorName: "개미투자자",
        kind: "other",
        status: "waiting",
        messages: [
          {
            id: "m-1",
            authorRole: "user",
            authorName: "개미투자자",
            body: "백테스트 기간은 최대 몇 년까지 되나요?",
            createdAtMs: scenario.now - HOUR,
          },
        ],
      },
    ],
  });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/chart");

  fixture.replyAsOperator("r-user-1", "종목 상장일 이후 전체 일봉을 쓸 수 있습니다.");

  const rail = page.getByRole("navigation", { name: "옆 막대" });
  const newsButton = rail.getByRole("button", { name: /^소식/ });
  await expect(newsButton.locator(".page-rail-badge")).toHaveText("1");
  await newsButton.click();

  const panel = page.getByTestId("comm-panel");
  const notifRow = panel.locator(".comm-news-item", { hasText: "요청에 답변이 왔습니다" });
  await expect(notifRow).toBeVisible();
  await notifRow.click();

  await expect(page).toHaveURL(/\/chart$/);
  await expect(rail.getByRole("button", { name: /^요청사항/ })).toHaveAttribute("aria-pressed", "true");
  await expect(panel).toContainText("답변 옴");
  await expect(panel).toContainText("종목 상장일 이후 전체 일봉을 쓸 수 있습니다.");

  await panel.getByPlaceholder("더 적을 내용이 있으면 남겨 주세요").fill("빠른 답변 감사합니다. 분봉도 궁금합니다.");
  await panel.getByRole("button", { name: "보내기", exact: true }).click();

  await expect(panel).toContainText("빠른 답변 감사합니다. 분봉도 궁금합니다.");
  await expect(panel).toContainText("답변 대기");
  await expect(panel).toContainText("답변을 기다리는 중입니다");
});

test("요청사항 페이지에서 소식의 답변 알림을 누르면 페이지 본문에 그 요청을 연다", async ({ page, scenario }) => {
  const fixture = new RequestsFixture(scenario, { requests: sampleSeeds(scenario.now).slice(0, 1).map((seed) => ({ ...seed, status: "waiting" as const, hasUnreadReply: false, messages: seed.messages.slice(0, 1) })) });
  fixture.replyAsOperator("r-answered", "같은 증상을 확인했습니다.");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/requests");
  const main = page.getByRole("main", { name: "요청사항" });

  await page.getByRole("navigation", { name: "옆 막대" }).getByRole("button", { name: /^소식/ }).click();
  const panel = page.getByTestId("comm-panel");
  await panel.locator(".comm-news-item", { hasText: "요청에 답변이 왔습니다" }).click();

  await expect(page).toHaveURL(/\/requests\/r-answered$/);
  await expect(main).toContainText("같은 증상을 확인했습니다.");
  await expect(panel).not.toHaveAttribute("data-panel-kind", "requests");
});

test("운영자 페이지 요청사항 탭과 옆 막대 배지가 답할 것을 오래된 순으로 처리하고 완료·다시 열기를 반영한다", async ({ page, scenario }) => {
  new RequestsFixture(scenario, {
    accountId: "acct-op",
    nickname: "운영자",
    roles: ["operator"],
    requests: sampleSeeds(scenario.now),
  });
  scenario.reply("/v1/ops/status", { body: SAMPLE_OPS_STATUS });

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/ops");

  const rail = page.getByRole("navigation", { name: "옆 막대" });
  const opsLink = rail.getByRole("link", { name: /^운영/ });
  await expect(opsLink.locator(".page-rail-badge")).toHaveText("2");

  const main = page.getByRole("main", { name: "운영" });
  const reqTab = main.getByRole("tab", { name: /요청사항/ });
  await expect(reqTab).toContainText("2");
  await reqTab.click();

  const list = main.locator(".rq-list");
  const rows = list.locator(".rq-row");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("호가창에서 잔량 합계를 숨길 수 있으면 좋겠습니다");
  await expect(rows.nth(1)).toContainText("ETF 화면에서 정렬을 바꾸면 고른 종목이 풀립니다");

  await main.getByPlaceholder("답변을 적어 주세요").fill("다음 업데이트에 잔량 합계 숨김 옵션을 넣겠습니다.");
  await main.getByRole("button", { name: "답변 보내기", exact: true }).click();

  await expect(rows).toHaveCount(1);
  await expect(opsLink.locator(".page-rail-badge")).toHaveText("1");

  await main.getByRole("radio", { name: /^전체/ }).click();
  await expect(rows).toHaveCount(3);
  await rows.filter({ hasText: "호가창에서 잔량 합계를 숨길 수 있으면 좋겠습니다" }).click();
  await expect(main.locator(".rq-head")).toContainText("답변함");

  await main.getByRole("button", { name: "완료로 바꾸기", exact: true }).click();
  await expect(main.locator(".rq-head")).toContainText("완료");

  await main.getByRole("button", { name: "다시 열기", exact: true }).click();
  await expect(main.locator(".rq-head")).toContainText("답변함");
});

test("24시간 10건 한도 초과 429 응답 시 사유를 보이고 작성 중인 초안을 지우지 않는다", async ({ page, scenario }) => {
  new RequestsFixture(scenario, {
    rateLimitedMessage: "요청은 24시간에 10건까지 보낼 수 있습니다",
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/requests");

  const main = page.getByRole("main", { name: "요청사항" });
  const textarea = main.getByPlaceholder("어떤 기능이 왜 필요한지 적어 주세요");
  await textarea.fill("한도 초과 테스트 초안입니다");
  await main.getByRole("button", { name: "보내기", exact: true }).click();

  await expect(main.getByRole("alert")).toContainText("요청은 24시간에 10건까지 보낼 수 있습니다");
  await expect(textarea).toHaveValue("한도 초과 테스트 초안입니다");
});

const MOBILE_MATRIX = [
  { width: 360, height: 844, theme: "light" as const },
  { width: 360, height: 844, theme: "dark" as const },
  { width: 390, height: 844, theme: "light" as const },
  { width: 390, height: 844, theme: "dark" as const },
] as const;

for (const { width, height, theme } of MOBILE_MATRIX) {
  test(`모바일 ${width}×${height} ${theme} 테마에서 가로 넘침과 44px 터치 크기 기준을 지킨다`, async ({ page, scenario }) => {
    new RequestsFixture(scenario, { requests: sampleSeeds(scenario.now) });
    await page.setViewportSize({ width, height });
    await page.addInitScript((mode) => {
      localStorage.setItem("vally.theme", `editorial-${mode}`);
    }, theme);

    await page.goto("/requests");
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const main = page.getByRole("main", { name: "요청사항" });

    await main.getByRole("radiogroup", { name: "종류" }).getByRole("radio", { name: "오류", exact: true }).click();
    await expect(main.getByTestId("request-screen-context")).toBeVisible();
    await expectNoHorizontalScroll(page);
    await expectTouchTargets(page);
    await expectInputsReadable(page);

    await page.getByTestId("phone-bottom-bar").getByRole("tab", { name: /내 요청/ }).click();
    await expect(main.locator(".rq-row").first()).toBeVisible();
    await expectNoHorizontalScroll(page);
    await expectTouchTargets(page);

    await main.locator(".rq-row").first().click();
    await expect(main.getByRole("button", { name: "내 요청 목록" })).toBeVisible();
    await expectNoHorizontalScroll(page);
    await expectTouchTargets(page);
    await expectInputsReadable(page);

    await main.getByRole("button", { name: "삭제", exact: true }).click();
    await expect(main.getByRole("button", { name: "취소", exact: true })).toBeVisible();
    await expectNoHorizontalScroll(page);
    await expectTouchTargets(page);
  });
}
