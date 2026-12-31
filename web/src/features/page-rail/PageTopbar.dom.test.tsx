// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { beforeEach, describe, expect, it } from "vitest";
import { installDomShims, resetDomAfterEach } from "../../test/domSetup";
import { ALL_PAGES, labelOfPage, pathOfPage, type NonWorkspacePageId } from "./pages";
import { PageTopbar } from "./PageTopbar";

const RAIL_SIDE_PAGES: readonly NonWorkspacePageId[] = ALL_PAGES
  .map((page) => page.id)
  .filter((id): id is NonWorkspacePageId => id !== "workspace" && id !== "home");

resetDomAfterEach();

describe("PageTopbar", () => {
  beforeEach(() => {
    installDomShims();
  });

  it.each(RAIL_SIDE_PAGES)(
    "%s 페이지 위 막대는 페이지 이름만 보이고 가로 사이트 메뉴와 커뮤니티 단추를 두지 않는다",
    (page) => {
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      try {
        const { container } = render(
          <QueryClientProvider client={client}>
            <MemoryRouter initialEntries={[pathOfPage(page)]}>
              <PageTopbar page={page} />
            </MemoryRouter>
          </QueryClientProvider>,
        );

        const title = container.querySelector(".page-topbar-title");
        expect(title?.textContent).toBe(labelOfPage(page));
        expect(container.querySelectorAll("nav")).toHaveLength(0);
        expect(screen.queryByRole("navigation")).toBeNull();
        expect(screen.getAllByRole("link")).toHaveLength(1);
        expect(screen.queryByRole("button", { name: "커뮤니티" })).toBeNull();
      } finally {
        client.clear();
      }
    },
  );

  it("시장은 페이지를 네 묶음으로 나눈 메뉴를 위 막대에 둔다", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    try {
      render(
        <QueryClientProvider client={client}>
          <MemoryRouter initialEntries={[pathOfPage("home")]}>
            <PageTopbar page="home" />
          </MemoryRouter>
        </QueryClientProvider>,
      );
      const nav = within(screen.getByRole("navigation", { name: "상단 메뉴" }));
      expect([...nav.getAllByRole("button"), ...nav.getAllByRole("link")].map((item) => item.textContent)).toEqual(["시장", "매매", "커뮤니티", "차트"]);
      fireEvent.click(nav.getByRole("button", { name: "매매" }));
      expect(within(screen.getByRole("menu", { name: "매매" })).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["매매 복기", "복기 분석", "수익 현황", "백테스트"]);
    } finally {
      client.clear();
    }
  });
});
