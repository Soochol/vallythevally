// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { COMMUNITY_DISCLAIMER, type PostItem } from "../../api/community";
import { useAccountStore } from "../../stores/account";
import { useSessionProfileStore } from "../../session/session";
import { useUiStore } from "../../stores/ui";
import { DEFAULT_UI_PREFS } from "../../persist/uiState";
import { stubQuoteBook } from "../../test/stubQuoteBook";
import { stubFetch } from "../../test/domHarness";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { PhoneShellChromeProvider } from "../phone-shell";
import { registerPhoneSurface } from "../surface/surfacePort";
import { BoardPage } from "./BoardPage";

const layout = vi.hoisted(() => ({ desktop: false }));

vi.mock("../../lib/media", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../lib/media")>();
  return {
    ...original,
    useMediaQuery: (query: string) =>
      query === original.DESKTOP_QUERY ? layout.desktop : original.useMediaQuery(query),
  };
});

resetDomAfterEach();

const SAMPLE_POST: PostItem = {
  id: "post-1",
  kind: "analysis",
  category: "analysis",
  title: "HBM 수요 분석",
  body: "SK하이닉스 실적 흐름과 메모리 업황을 정리했습니다.",
  symbols: ["000660", "005930"],
  images: [],
  authorAccount: "user-2",
  authorName: "민수",
  authorIsOperator: false,
  isMine: false,
  pinnedNotice: false,
  editorPick: true,
  hidden: false,
  hiddenReason: null,
  folded: false,
  voteCount: 12,
  voted: false,
  commentCount: 3,
  reportCount: 0,
  createdAtMs: 1_710_000_000_000,
  updatedAtMs: 1_710_000_000_000,
};

function renderBoard(initialEntry = "/board") {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const onOpenMenu = vi.fn();
  const onOpenSearch = vi.fn();
  const onOpenHome = vi.fn();
  const menuButtonRef = { current: null };

  const utils = render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <PhoneShellChromeProvider
          value={{
            menuOpen: false,
            menuButtonRef,
            onOpenMenu,
            onOpenSearch,
            onOpenHome,
          }}
        >
          <Routes>
            <Route path="/board" element={<BoardPage />} />
            <Route path="/board/:postId" element={<BoardPage />} />
          </Routes>
        </PhoneShellChromeProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  return { ...utils, queryClient, onOpenMenu, onOpenSearch };
}

beforeEach(() => {
  installDomShims();
  layout.desktop = false;
  useUiStore.getState().load(DEFAULT_UI_PREFS, {});
  useSessionProfileStore.setState({ nickname: null, chosenNickname: "테스터", email: null });
  useAccountStore.setState({
    status: {
      state: "signed_in",
      provider: "google",
      accountId: "user-1",
      signedInAt: 1_700_000_000,
      sync: {
        state: "running",
        lastSuccessAt: 1_700_000_000,
        pendingDocuments: 0,
        refusedDocuments: 0,
        lastError: null,
      },
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

test("휴대폰 커뮤니티 목록은 하단 2탭(인기·최신), 종목명+등락률 배지, 글 찾기를 제공하고 분류 필터는 숨긴다", async () => {
  const seenFeeds: string[] = [];
  const seenCats: (string | null)[] = [];

  stubFetch(({ pathname, url }) => {
    if (pathname === "/v1/community/inbox") {
      return { body: { broadcasts: [] } };
    }
    if (pathname === "/v1/community/posts") {
      seenFeeds.push(url.searchParams.get("feed") ?? "popular");
      seenCats.push(url.searchParams.get("cat"));
      return {
        body: {
          notices: [],
          posts: [SAMPLE_POST],
          total: 1,
          hasMore: false,
        },
      };
    }
    if (pathname === "/api/symbols/000660") {
      return { body: { code: "000660", name: "SK하이닉스", market: "KOSPI", kind: "stock" } };
    }
    if (pathname === "/api/symbols/005930") {
      return { body: { code: "005930", name: "삼성전자", market: "KOSPI", kind: "stock" } };
    }
    if (pathname === "/api/quotes") {
      return {
        body: [
          {
            symbol: "000660",
            price: 210_000,
            change: 7_500,
            changeRate: 3.69,
            volume: 1_000_000,
            t: 1_710_000_000,
            source: "rest",
            venue: "combined",
          },
          {
            symbol: "005930",
            price: 74_000,
            change: -1_000,
            changeRate: -1.33,
            volume: 2_000_000,
            t: 1_710_000_000,
            source: "rest",
            venue: "combined",
          },
        ],
      };
    }
    return { body: {} };
  });

  renderBoard("/board");

  expect(screen.getByTestId("phone-header-title").textContent).toBe("커뮤니티");
  expect(screen.getByTestId("phone-board-write")).toBeTruthy();

  const bottomBar = screen.getByTestId("phone-bottom-bar");
  const tabs = within(bottomBar).getAllByRole("tab");
  expect(tabs.map((t) => t.textContent)).toEqual(["인기", "최신"]);
  expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
  expect(screen.queryByTestId("phone-board-category-btn")).toBeNull();
  expect(screen.queryByRole("button", { name: /모든 글/ })).toBeNull();

  const card = await screen.findByTestId("phone-board-post");
  expect(card.textContent).toContain("HBM 수요 분석");
  expect(card.textContent).toContain("추천 12 · 댓글 3");

  await waitFor(() => {
    expect(card.textContent).toContain("SK하이닉스");
    expect(card.textContent).toContain("+3.69%");
    expect(card.textContent).toContain("삼성전자");
    expect(card.textContent).toContain("−1.33%");
  });

  const skRate = card.querySelector('[data-symbol="000660"] .phone-board-sym-rate');
  const ssRate = card.querySelector('[data-symbol="005930"] .phone-board-sym-rate');
  expect(skRate?.getAttribute("data-tone")).toBe("up");
  expect(ssRate?.getAttribute("data-tone")).toBe("down");

  fireEvent.click(within(bottomBar).getByRole("tab", { name: "최신" }));
  await waitFor(() => {
    expect(within(bottomBar).getByRole("tab", { name: "최신" }).getAttribute("aria-selected")).toBe("true");
    expect(seenFeeds).toContain("latest");
  });
  expect(seenCats.every((c) => c === null)).toBe(true);

  const searchToggle = screen.getByTestId("phone-board-search-toggle");
  expect(searchToggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(searchToggle);
  expect(searchToggle.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByPlaceholderText("제목, 내용 검색")).toBeTruthy();
});

test("휴대폰에서 /board?feed=picks&cat=analysis로 진입하면 인기 탭과 분류 없는 인기 목록을 보여준다", async () => {
  const requests: { feed: string | null; cat: string | null }[] = [];

  stubFetch(({ pathname, url }) => {
    if (pathname === "/v1/community/inbox") return { body: { broadcasts: [] } };
    if (pathname === "/v1/community/posts") {
      requests.push({
        feed: url.searchParams.get("feed"),
        cat: url.searchParams.get("cat"),
      });
      return {
        body: {
          notices: [],
          posts: [SAMPLE_POST],
          total: 1,
          hasMore: false,
        },
      };
    }
    if (pathname === "/api/quotes") return { body: [] };
    return { body: {} };
  });

  renderBoard("/board?feed=picks&cat=analysis");

  const bottomBar = screen.getByTestId("phone-bottom-bar");
  const tabs = within(bottomBar).getAllByRole("tab");
  expect(tabs.map((t) => t.textContent)).toEqual(["인기", "최신"]);
  expect(within(bottomBar).getByRole("tab", { name: "인기" }).getAttribute("aria-selected")).toBe("true");

  await screen.findByTestId("phone-board-post");
  expect(requests).toEqual([{ feed: "popular", cat: null }]);
});

test("정렬을 바꿔도 아직 보내지 않은 검색어를 지우지 않는다", async () => {
  stubFetch(({ pathname }) => {
    if (pathname === "/v1/community/inbox") return { body: { broadcasts: [] } };
    if (pathname === "/v1/community/posts") {
      return { body: { notices: [], posts: [SAMPLE_POST], total: 1, hasMore: false } };
    }
    if (pathname === "/api/quotes") return { body: [] };
    return { body: {} };
  });

  renderBoard("/board");
  await screen.findByTestId("phone-board-post");

  fireEvent.click(screen.getByTestId("phone-board-search-toggle"));
  const searchInput = screen.getByRole<HTMLInputElement>("textbox", { name: "게시판 검색" });
  fireEvent.change(searchInput, { target: { value: "하이닉스" } });

  const latestTab = within(screen.getByTestId("phone-bottom-bar")).getByRole("tab", { name: "최신" });
  fireEvent.click(latestTab);
  await waitFor(() => expect(latestTab.getAttribute("aria-selected")).toBe("true"));

  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "게시판 검색" }).value).toBe("하이닉스");
});

test("휴대폰에서 /board?cat=notice로 진입하면 공지 목록 쿼리를 유지한다", async () => {
  const requests: { kind: string | null; feed: string | null; cat: string | null }[] = [];
  const noticePost: PostItem = {
    ...SAMPLE_POST,
    id: "notice-1",
    kind: "notice",
    category: "notice",
    title: "서비스 점검 안내",
    body: "주말 점검 일정을 안내드립니다.",
  };

  stubFetch(({ pathname, url }) => {
    if (pathname === "/v1/community/inbox") return { body: { broadcasts: [] } };
    if (pathname === "/v1/community/posts") {
      requests.push({
        kind: url.searchParams.get("kind"),
        feed: url.searchParams.get("feed"),
        cat: url.searchParams.get("cat"),
      });
      return {
        body: {
          notices: [],
          posts: [noticePost],
          total: 1,
          hasMore: false,
        },
      };
    }
    if (pathname === "/api/quotes") return { body: [] };
    return { body: {} };
  });

  renderBoard("/board?cat=notice");

  const card = await screen.findByTestId("phone-board-post");
  expect(card.textContent).toContain("서비스 점검 안내");
  expect(screen.getByTestId("phone-board-notice-chip")).toBeTruthy();
  expect(requests).toEqual([{ kind: "notice", feed: "popular", cat: "notice" }]);
});

test("휴대폰 글 목록은 REST 시세가 비어도 quoteBook 폴백으로 등락률을 표시한다", async () => {
  stubQuoteBook().set("000660", "realtime", 2.38);

  stubFetch(({ pathname }) => {
    if (pathname === "/v1/community/inbox") return { body: { broadcasts: [] } };
    if (pathname === "/v1/community/posts") {
      return { body: { notices: [], posts: [SAMPLE_POST], total: 1, hasMore: false } };
    }
    if (pathname === "/api/symbols/000660") {
      return { body: { code: "000660", name: "SK하이닉스", market: "KOSPI", kind: "stock" } };
    }
    if (pathname === "/api/quotes") return { body: [] };
    return { body: {} };
  });

  renderBoard("/board");

  const card = await screen.findByTestId("phone-board-post");
  await waitFor(() => {
    expect(card.textContent).toContain("SK하이닉스");
    expect(card.textContent).toContain("+2.38%");
  });
});

test("휴대폰 글 목록의 등락률은 예상체결가에 *를 붙이고 같은 등락률의 첫 체결에 떼어낸다", async () => {
  const book = stubQuoteBook();
  book.set("000660", "expected", 2.38);
  stubFetch(({ pathname }) => {
    if (pathname === "/v1/community/inbox") return { body: { broadcasts: [] } };
    if (pathname === "/v1/community/posts") return { body: { notices: [], posts: [SAMPLE_POST], total: 1, hasMore: false } };
    if (pathname === "/api/quotes") return { body: [] };
    return { body: {} };
  });
  renderBoard("/board");
  await screen.findByTestId("phone-board-post");
  const rate = () => document.querySelector('[data-symbol="000660"] .phone-board-sym-rate')?.parentElement?.textContent;
  await waitFor(() => expect(rate()).toContain("+2.38%* 예상체결"));
  act(() => book.set("000660", "realtime", 2.38));
  expect(rate()).toContain("+2.38%");
  expect(rate()).not.toContain("*");
});

test("휴대폰 글 상세의 종목 카드는 예상체결가에 *를 붙이고 체결가에는 붙이지 않는다", async () => {
  const book = stubQuoteBook();
  book.set("000660", "expected", 2.38);
  book.set("005930", "realtime", 2.38);
  stubFetch(({ pathname }) => {
    if (pathname === "/v1/community/inbox") return { body: { broadcasts: [] } };
    if (pathname === "/v1/community/posts/post-1") return { body: { post: SAMPLE_POST, comments: [], disclaimer: COMMUNITY_DISCLAIMER } };
    if (pathname === "/api/quotes") return { body: [] };
    return { body: {} };
  });
  renderBoard("/board/post-1");
  await screen.findAllByTestId("phone-board-sym-card");
  const priceOf = (code: string) => document.querySelector(`[data-symbol="${code}"] .phone-board-sym-card-price`)?.textContent;
  expect(priceOf("000660")).toBe("215,000* 예상체결");
  expect(priceOf("005930")).toBe("215,000");
});

test("휴대폰 글 상세는 하단 탭 없이 댓글 입력 바, 종목 카드 클릭, 더 보기 시트를 제공한다", async () => {
  const openStockSpy = vi.fn();
  const unregister = registerPhoneSurface({
    openStock: openStockSpy,
    openScreener: () => {},
  });

  const createdComments: string[] = [];

  stubFetch(({ pathname, method, json }) => {
    if (pathname === "/v1/community/inbox") return { body: { broadcasts: [] } };
    if (pathname === "/v1/community/posts/post-1") {
      return {
        body: {
          post: SAMPLE_POST,
          comments: [
            {
              id: "c-1",
              postId: "post-1",
              body: "좋은 정리 감사합니다",
              authorAccount: "user-3",
              authorName: "지영",
              authorIsOperator: false,
              isMine: false,
              hidden: false,
              hiddenReason: null,
              createdAtMs: 1_710_000_100_000,
            },
          ],
          disclaimer: COMMUNITY_DISCLAIMER,
        },
      };
    }
    if (pathname === "/v1/community/posts/post-1/comments" && method === "POST") {
      const parsed = json() as { body: string };
      createdComments.push(parsed.body);
      return { body: { id: "c-2" } };
    }
    if (pathname === "/v1/community/posts") {
      return { body: { notices: [], posts: [SAMPLE_POST], total: 1, hasMore: false } };
    }
    if (pathname === "/api/symbols/000660") {
      return { body: { code: "000660", name: "SK하이닉스", market: "KOSPI", kind: "stock" } };
    }
    if (pathname === "/api/quotes") {
      return {
        body: [
          {
            symbol: "000660",
            price: 210_000,
            change: 7_500,
            changeRate: 3.69,
            volume: 1_000_000,
            t: 1_710_000_000,
            source: "rest",
            venue: "combined",
          },
        ],
      };
    }
    return { body: {} };
  });

  try {
    renderBoard("/board/post-1");

    expect(screen.queryByTestId("phone-bottom-bar")).toBeNull();
    expect(screen.queryByRole("button", { name: "종목 검색" })).toBeNull();
    expect(screen.getByTestId("phone-board-more")).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByRole("heading", { name: "HBM 수요 분석", level: 2 })).toBeTruthy();
    });
    expect(screen.getByTestId("post-disclaimer").textContent).toBe(COMMUNITY_DISCLAIMER);

    const symCards = await screen.findAllByTestId("phone-board-sym-card");
    await waitFor(() => {
      expect(symCards[0]?.textContent).toContain("SK하이닉스");
      expect(symCards[0]?.textContent).toContain("210,000");
      expect(symCards[0]?.textContent).toContain("+3.69%");
    });

    fireEvent.click(symCards[0]!);
    expect(openStockSpy).toHaveBeenCalledWith({ code: "000660", name: "SK하이닉스" });

    const commentBar = screen.getByTestId("phone-board-comment-bar");
    const input = within(commentBar).getByPlaceholderText("댓글 남기기");
    const submitBtn = within(commentBar).getByRole("button", { name: "등록" });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(input, { target: { value: "공감합니다" } });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(false);
    fireEvent.submit(commentBar);

    await waitFor(() => {
      expect(createdComments).toEqual(["공감합니다"]);
    });

    fireEvent.click(screen.getByTestId("phone-board-more"));
    const moreSheet = screen.getByTestId("phone-board-more-sheet");
    expect(within(moreSheet).getByRole("button", { name: "목록으로" })).toBeTruthy();
    expect(within(moreSheet).getByRole("button", { name: "신고" })).toBeTruthy();

    fireEvent.click(within(moreSheet).getByRole("button", { name: "목록으로" }));
    await waitFor(() => {
      expect(screen.getByTestId("phone-board-screen")).toBeTruthy();
    });
  } finally {
    unregister();
  }
});

test("데스크톱 폭에서는 기존 게시판 페이지 틀을 유지하고 휴대폰 하단 바를 그리지 않는다", async () => {
  layout.desktop = true;
  stubFetch(({ pathname }) => {
    if (pathname === "/v1/community/posts") {
      return { body: { notices: [], posts: [SAMPLE_POST], total: 1, hasMore: false } };
    }
    return { body: {} };
  });

  renderBoard("/board");

  expect(screen.queryByTestId("phone-bottom-bar")).toBeNull();
  expect(screen.queryByTestId("phone-board-screen")).toBeNull();
  await waitFor(() => {
    expect(screen.getByText("HBM 수요 분석")).toBeTruthy();
  });
});
